import { modPositive, roundWithPrecision, tile2lat, tile2lon } from '../utils/math';

import { GridInterface, GridPoint } from './interface';
import {
	bilinearAngleNaNAware,
	bilinearNaNAware,
	catmullRom1D,
	monotoneHermite
} from './interpolations';

import { Bounds, DimensionRange, GaussianGridData, InterpolationMethod } from '../types';

/**
 * A whole number brought into [0, n). Every sample wraps several indices, and
 * the `%` of two doubles, which `modPositive` takes twice, costs far more than
 * this division.
 */
const wrapIndex = (index: number, n: number): number => index - n * Math.floor(index / n);

/** `wrapIndex` for the neighbours of an index within [0, n), at most one turn outside it. */
const wrapNeighbour = (index: number, n: number): number =>
	index < 0 ? index + n : index >= n ? index - n : index;

/**
 * NaN-aware bilinear between two latitude rows at `lon`. A row is given by
 * where it starts in `values` (`base`) and its number of points (`nx`). The
 * rows differ in length, so the cell is a trapezoid with a horizontal fraction
 * of its own on either edge; the shared bilinear handles that and the
 * masked-corner triangle cases. `direction` blends the values as angles.
 */
const linearBetweenRows = (
	values: Float32Array,
	baseLower: number,
	nxLower: number,
	baseUpper: number,
	nxUpper: number,
	lon: number,
	yFraction: number,
	direction: boolean
): number => {
	const xRealLower = lon / (360 / nxLower);
	const xRealUpper = lon / (360 / nxUpper);
	const xLower0 = wrapIndex(Math.floor(xRealLower), nxLower);
	const xUpper0 = wrapIndex(Math.floor(xRealUpper), nxUpper);
	const p0 = values[baseLower + xLower0];
	const p1 = values[baseLower + wrapNeighbour(xLower0 + 1, nxLower)];
	const p2 = values[baseUpper + xUpper0];
	const p3 = values[baseUpper + wrapNeighbour(xUpper0 + 1, nxUpper)];
	const xFractionLower = xRealLower - Math.floor(xRealLower);
	const xFractionUpper = xRealUpper - Math.floor(xRealUpper);
	return direction
		? bilinearAngleNaNAware(p0, p1, p2, p3, xFractionLower, xFractionUpper, yFraction)
		: bilinearNaNAware(p0, p1, p2, p3, xFractionLower, xFractionUpper, yFraction);
};

/**
 * A latitude row's value at `lon` from a 4-point cubic stencil that wraps
 * around the row. NaN if any of the four samples is missing.
 */
const splineInRow = (
	values: Float32Array,
	base: number,
	nx: number,
	lon: number,
	monotone: boolean
): number => {
	const xReal = lon / (360 / nx);
	const x0 = wrapIndex(Math.floor(xReal), nx);
	const t = xReal - Math.floor(xReal);

	const pm1 = values[base + wrapNeighbour(x0 - 1, nx)];
	const p0 = values[base + x0];
	const p1 = values[base + wrapNeighbour(x0 + 1, nx)];
	const p2 = values[base + wrapNeighbour(x0 + 2, nx)];

	if (!isFinite(pm1) || !isFinite(p0) || !isFinite(p1) || !isFinite(p2)) {
		return NaN;
	}
	return monotone ? monotoneHermite(t, pm1, p0, p1, p2) : catmullRom1D(t, pm1, p0, p1, p2);
};

/**
 * Implementation of a Gaussian grid projection for mapping, specifically the O1280 version used by ECMWF IFS
 */
export class GaussianGrid implements GridInterface {
	// should always be 1 for gaussian grids!
	private readonly ny: number;
	// nx contains all grid points in a single dimension
	private readonly nx: number;
	// nxStart can be used to read partial data
	// it basically shifts the indices when accessing the data
	private readonly nxStart: number;

	private readonly latitudeLines: number;

	constructor(data: GaussianGridData, ranges: DimensionRange[] | null = null) {
		this.latitudeLines = data.gaussianGridLatitudeLines;

		if (!ranges) {
			ranges = [
				{ start: 0, end: data.ny },
				{ start: 0, end: data.nx }
			];
		}
		this.nx = data.nx;
		this.nxStart = ranges[1].start;
		this.ny = data.ny;
	}

	getBounds(): Bounds {
		// FIXME: global for now
		return [-180, -90, 180, 90];
	}

	getBoundaryPolygon(): Array<[number, number]> {
		// All gaussian grids are global, so the outline is just the nominal world
		// rectangle (it is never drawn as a domain border).
		const [minLon, minLat, maxLon, maxLat] = this.getBounds();
		return [
			[minLon, minLat],
			[maxLon, minLat],
			[maxLon, maxLat],
			[minLon, maxLat],
			[minLon, minLat]
		];
	}

	getCellPolygon(lat: number, lon: number): Array<[number, number]> | null {
		// Same node as getNearestNeighborValue, on the evenly spaced row
		// latitudes forEachPoint places the nodes on; the row's own longitude
		// step makes the cells narrower towards the poles
		const latitudeLines = this.latitudeLines;
		const dy = 180 / (2 * latitudeLines + 0.5);
		const y = this.nearestRow(lat);
		const dx = 360 / this.nxOf(y);
		const x = modPositive(Math.round(lon / dx), this.nxOf(y));
		const nodeLat = (latitudeLines - y - 1) * dy + dy / 2;
		// Nearest sampling keeps reading the outermost rows up to the poles
		const south = y === 2 * latitudeLines - 1 ? -90 : nodeLat - dy / 2;
		const north = y === 0 ? 90 : nodeLat + dy / 2;
		// The node's longitude on the same turn as `lon`
		const nodeLon = x * dx + 360 * Math.round((lon - x * dx) / 360);
		return [
			[nodeLon - dx / 2, south],
			[nodeLon + dx / 2, south],
			[nodeLon + dx / 2, north],
			[nodeLon - dx / 2, north],
			[nodeLon - dx / 2, south]
		];
	}

	getCenter(): { lng: number; lat: number } {
		// FIXME: Center hardcoded for now
		return { lng: 0, lat: 0 };
	}

	getCoveringRanges(south: number, _west: number, north: number, _east: number): DimensionRange[] {
		const northY = this.yLower(north);
		const southY = this.yLower(south) + 2; // This makes sure we cover at least two latitude rows, which is needed for very high zoom levels

		// We need to treat border points specially, because the yLower function is not well behaved at the poles
		let southX: number;
		const southIntegral = this.integral(southY);
		if (southY > this.latitudeLines * 2 || southIntegral >= this.nx) {
			southX = this.nx;
		} else {
			southX = this.integral(southY) % this.nx;
		}

		let northX: number;
		const moduloNorth = (this.latitudeLines * 2) % northY;
		if (moduloNorth < 2) {
			northX = 0;
		} else {
			northX = this.integral(northY) % this.nx;
		}

		return [
			{ start: 0, end: this.ny },
			{ start: northX, end: southX }
		];
	}

	/**
	 * Number of points in the grid
	 */
	private get count(): number {
		return 4 * this.latitudeLines * (this.latitudeLines + 9); // 6599680
	}

	/**
	 * Get the number of points in a specific latitude line
	 * @param y - The latitude line index
	 */
	nxOf(y: number): number {
		return y < this.latitudeLines ? 20 + y * 4 : (2 * this.latitudeLines - y - 1) * 4 + 20;
	}

	private integral(y: number): number {
		return y < this.latitudeLines
			? 2 * y * y + 18 * y - this.nxStart
			: this.count -
					(2 * (2 * this.latitudeLines - y) * (2 * this.latitudeLines - y) +
						18 * (2 * this.latitudeLines - y)) -
					this.nxStart;
	}

	getInterpolatedValue(
		values: Float32Array,
		lat: number,
		lon: number,
		method: InterpolationMethod
	): number {
		return this.samplePoint(values, lat, lon, method);
	}

	/// Values is the 1D array of all HRES values (6 million something values)
	getLinearInterpolatedValue(values: Float32Array, lat: number, lon: number): number {
		return this.samplePoint(values, lat, lon, 'linear');
	}

	getLinearInterpolatedDirection(values: Float32Array, lat: number, lon: number): number {
		return this.samplePoint(values, lat, lon, 'direction');
	}

	/// Values is the 1D array of all HRES values (6 million something values)
	getNearestNeighborValue(values: Float32Array, lat: number, lon: number): number {
		return this.samplePoint(values, lat, lon, 'nearest');
	}

	/**
	 * A mercator tile a row of pixels at a time: the pixels of a row share
	 * their latitude, and with it everything `sampleRow` works out once. The
	 * values are those of `getInterpolatedValue` at the pixel centres.
	 */
	renderTile(
		values: Float32Array,
		x: number,
		y: number,
		z: number,
		tileSize: number,
		method: InterpolationMethod
	): Float64Array {
		const raster = new Float64Array(tileSize * tileSize);
		const lons = new Float64Array(tileSize);
		for (let j = 0; j < tileSize; j++) {
			lons[j] = tile2lon(x + (j + 0.5) / tileSize, z);
		}
		for (let i = 0; i < tileSize; i++) {
			const lat = tile2lat(y + (i + 0.5) / tileSize, z);
			this.sampleRow(values, lat, lons, method, raster, i * tileSize);
		}
		return raster;
	}

	// A point is sampled as a row of one
	private readonly pointLon = new Float64Array(1);
	private readonly pointValue = new Float64Array(1);

	private samplePoint(
		values: Float32Array,
		lat: number,
		lon: number,
		method: InterpolationMethod | 'direction'
	): number {
		this.pointLon[0] = lon;
		this.sampleRow(values, lat, this.pointLon, method, this.pointValue, 0);
		return this.pointValue[0];
	}

	/**
	 * Samples the latitude `lat` at every longitude of `lons` into `out`, from
	 * `offset` on. Which rows lie around a latitude, how many points they have
	 * and where they start in the values only depends on the latitude, so it
	 * is worked out once for all the longitudes. `'direction'` is `'linear'`
	 * for an angular field in degrees.
	 */
	private sampleRow(
		values: Float32Array,
		lat: number,
		lons: Float64Array,
		method: InterpolationMethod | 'direction',
		out: Float64Array,
		offset: number
	): void {
		switch (method) {
			case 'nearest': {
				const y = this.nearestRow(lat);
				const nx = this.nxOf(y);
				const dx = 360 / nx;
				const integral = this.integral(y);
				for (let j = 0; j < lons.length; j++) {
					out[offset + j] = values[integral + wrapIndex(Math.floor(lons[j] / dx + 0.5), nx)];
				}
				return;
			}
			case 'linear':
			case 'direction':
			case 'cubic':
			case 'monotone':
				break;
			default: {
				// Exhaustiveness check; also throws at runtime for untyped callers.
				const _exhaustive: never = method;
				throw new Error(`Unknown interpolation method: ${_exhaustive}`);
			}
		}

		const latitudeLines = this.latitudeLines;
		const rows = 2 * latitudeLines;
		const dy = 180 / (rows + 0.5);
		const yReal = latitudeLines - 1 - (lat - dy / 2) / dy;
		const yFloor = Math.floor(yReal);
		const yFraction = yReal - yFloor;

		// The two rows around the latitude, between which linear interpolates
		const yLower = wrapIndex(yFloor, rows);
		const yUpper = yLower + 1;
		const nxLower = this.nxOf(yLower);
		const nxUpper = this.nxOf(yUpper);
		const integralLower = this.integral(yLower);
		const integralUpper = this.integral(yUpper);
		const direction = method === 'direction';

		// Separable bicubic on the reduced Gaussian grid. Because every latitude row
		// has its own number of longitude points (nxOf), the 4x4 stencil used on a
		// regular grid does not line up across rows. Instead we interpolate each of
		// the 4 surrounding latitude rows independently in longitude (a 4-point stencil
		// that wraps around the row), then combine those 4 row-results in latitude.
		// `monotone` selects shape-preserving PCHIP slopes; otherwise Catmull-Rom with
		// the same inner-cell overshoot clamp the regular grid uses. The 4-row latitude
		// stencil is unavailable near the poles (latitude does not wrap) and a missing
		// (NaN) sample would smear, so both cases fall back to NaN-aware bilinear.
		const cubic = (method === 'cubic' || method === 'monotone') && yFloor >= 1 && yFloor < rows - 2;
		if (!cubic) {
			for (let j = 0; j < lons.length; j++) {
				out[offset + j] = linearBetweenRows(
					values,
					integralLower,
					nxLower,
					integralUpper,
					nxUpper,
					lons[j],
					yFraction,
					direction
				);
			}
			return;
		}

		const monotone = method === 'monotone';
		const nxAbove = this.nxOf(yFloor - 1);
		const nxBelow = this.nxOf(yFloor + 2);
		const integralAbove = this.integral(yFloor - 1);
		const integralBelow = this.integral(yFloor + 2);
		for (let j = 0; j < lons.length; j++) {
			const lon = lons[j];
			const r0 = splineInRow(values, integralAbove, nxAbove, lon, monotone);
			const r1 = splineInRow(values, integralLower, nxLower, lon, monotone);
			const r2 = splineInRow(values, integralUpper, nxUpper, lon, monotone);
			const r3 = splineInRow(values, integralBelow, nxBelow, lon, monotone);
			if (!isFinite(r0) || !isFinite(r1) || !isFinite(r2) || !isFinite(r3)) {
				out[offset + j] = linearBetweenRows(
					values,
					integralLower,
					nxLower,
					integralUpper,
					nxUpper,
					lon,
					yFraction,
					false
				);
			} else if (monotone) {
				out[offset + j] = roundWithPrecision(monotoneHermite(yFraction, r0, r1, r2, r3));
			} else {
				// Catmull-Rom can ring past the data; clamp to the inner cell (the two
				// latitude rows that bracket the sample, and their bracketing longitude
				// samples) exactly like interpolateCubic on the regular grid.
				const result = catmullRom1D(yFraction, r0, r1, r2, r3);
				const xLower0 = wrapIndex(Math.floor(lon / (360 / nxLower)), nxLower);
				const xUpper0 = wrapIndex(Math.floor(lon / (360 / nxUpper)), nxUpper);
				const p0 = values[integralLower + xLower0];
				const p1 = values[integralLower + wrapNeighbour(xLower0 + 1, nxLower)];
				const p2 = values[integralUpper + xUpper0];
				const p3 = values[integralUpper + wrapNeighbour(xUpper0 + 1, nxUpper)];
				const lo = Math.min(p0, p1, p2, p3);
				const hi = Math.max(p0, p1, p2, p3);
				out[offset + j] = roundWithPrecision(Math.min(Math.max(result, lo), hi));
			}
		}
	}

	/**
	 * Index of the latitude row nearest to `lat`. Clamped, not wrapped: past
	 * the outermost rows (within half a row of a pole) the nearest row is the
	 * outermost one, not a row of the opposite hemisphere.
	 */
	private nearestRow(lat: number): number {
		const latitudeLines = this.latitudeLines;
		const dy = 180 / (2 * latitudeLines + 0.5);
		const y = Math.round(latitudeLines - 1 - (lat - dy / 2) / dy);
		return Math.min(Math.max(y, 0), 2 * latitudeLines - 1);
	}

	// FIXME: This function might not behave well at the poles!
	private yLower(lat: number) {
		const latitudeLines = this.latitudeLines;
		const dy = 180 / (2 * latitudeLines + 0.5);
		return modPositive(Math.floor(latitudeLines - 1 - (lat - dy / 2) / dy), 2 * latitudeLines);
	}

	forEachPoint(callback: (point: GridPoint) => void | false, bounds?: Bounds): void {
		const dy = 180 / (2 * this.latitudeLines + 0.5);
		for (let y = 0; y < 2 * this.latitudeLines; y++) {
			const lat = (this.latitudeLines - y - 1) * dy + dy / 2;
			if (bounds && (lat < bounds[1] || lat > bounds[3])) continue;
			const nx = this.nxOf(y);
			const dx = 360 / nx;
			const integralY = this.integral(y);
			for (let x = 0; x < nx; x++) {
				const lon = x * dx;
				const adjustedLon = lon >= 180 ? lon - 360 : lon;
				if (bounds && (adjustedLon < bounds[0] || adjustedLon > bounds[2])) continue;
				const index = integralY + x;
				const result = callback({ index, lat, lon: adjustedLon });
				if (result === false) return;
			}
		}
	}
}
