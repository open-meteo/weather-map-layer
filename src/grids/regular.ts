import { tile2lat, tile2lon } from '../utils/math';

import { GridInterface, GridPoint } from './interface';
import {
	interpolateCubic,
	interpolateLinear,
	interpolateLinearAngle,
	interpolateMonotone,
	interpolateNearest
} from './interpolations';

import { Bounds, DimensionRange, InterpolationMethod, RegularGridData } from '../types';

// Regular grid implementation
export class RegularGrid implements GridInterface {
	private nx: number;
	private ny: number;
	private dx: number;
	private dy: number;

	// Coordinates at grid index [0, 0]
	private originLon: number;
	private originLat: number;

	// Bounds: [west, south, east, north]
	private bounds: Bounds;
	private longitudeWrap: boolean;
	// True only for global grids stored one grid point short of the seam (e.g.
	// ICON), whose final cell is physically 2*dx wide. Complete global grids
	// (e.g. GFS/GEFS) keep a normal final cell.
	private wrapLastCellDouble: boolean;
	private center?: { lng: number; lat: number };

	constructor(data: RegularGridData, ranges: DimensionRange[] | null = null) {
		// normalise both forms to an origin (lonMin/latMin) + spacing (dx/dy)
		let originLon: number;
		let originLat: number;
		if (data.latitude && data.longitude) {
			originLon = data.longitude[0];
			originLat = data.latitude[0];
			// inclusive bounds: divide by (n - 1) so the last node lands on the upper bound
			this.dx = (data.longitude[1] - data.longitude[0]) / (data.nx - 1);
			this.dy = (data.latitude[1] - data.latitude[0]) / (data.ny - 1);
		} else {
			originLon = data.lonMin;
			originLat = data.latMin;
			this.dx = data.dx;
			this.dy = data.dy;
		}

		if (!ranges) {
			// if ranges are not provided, use the full grid dimensions
			ranges = [
				{ start: 0, end: data.ny },
				{ start: 0, end: data.nx }
			];
		} else {
			// check that we don't exceed the grid dimensions
			if (
				ranges[0].start < 0 ||
				ranges[0].start > data.ny ||
				ranges[0].end < 0 ||
				ranges[0].end > data.ny
			) {
				throw new Error('Invalid y range');
			}
			if (
				ranges[1].start < 0 ||
				ranges[1].start > data.nx ||
				ranges[1].end < 0 ||
				ranges[1].end > data.nx
			) {
				throw new Error('Invalid x range');
			}
		}

		this.nx = ranges[1].end - ranges[1].start;
		this.ny = ranges[0].end - ranges[0].start;

		// Origin = coordinates at grid index [0, 0] of this (sub)grid
		this.originLon = originLon + this.dx * ranges[1].start;
		this.originLat = originLat + this.dy * ranges[0].start;

		// End = coordinates one step past the last grid index
		const endLon = originLon + this.dx * ranges[1].end;
		const endLat = originLat + this.dy * ranges[0].end;

		// Bounds: [west, south, east, north]
		// Longitude preserves natural direction for antimeridian support
		// Latitude is always ordered south <= north
		const west = this.dx >= 0 ? this.originLon : endLon;
		const east = this.dx >= 0 ? endLon : this.originLon;
		const south = this.dy >= 0 ? this.originLat : endLat;
		const north = this.dy >= 0 ? endLat : this.originLat;
		this.bounds = [west, south, east, north];

		// Detect global longitude wrapping relative to the grid resolution so it
		// holds at any dx. A complete global grid spans |dx|*nx == 360; some grids
		// (ICON family) are stored one grid point short, spanning |dx|*nx == 360 - |dx|.
		// Both must wrap across the antimeridian — anything ≥2 cells short is
		// regional. The old hardcoded 359.875 threshold only matched the 0.125°
		// ICON grid, so e.g. dwd_icon_eps (0.25°, 359.75°) failed to wrap and left
		// a missing column at the antimeridian.
		const absDx = Math.abs(this.dx);
		const lonSpan = this.nx * absDx;
		this.longitudeWrap = lonSpan >= 360 - 1.5 * absDx;
		// Only the one-grid-point-short grids have a final cell that is physically
		// 2*dx wide (the seam node is missing and bridged by the wrap column). A
		// truly complete global grid already has a full-width final cell, so
		// widening it shifts the last column and smears the data near the
		// antimeridian (the artefact seen on e.g. ncep_gefs025/ncep_gfs025).
		this.wrapLastCellDouble = this.longitudeWrap && lonSpan < 360 - 0.5 * absDx;
	}

	/** Grid cell and in-cell fractions for a coordinate, or null outside the grid. */
	private locate(
		lat: number,
		lon: number
	): { x: number; y: number; xFraction: number; yFraction: number } | null {
		// Compute floating-point grid indices from origin
		let xRaw = (lon - this.originLon) / this.dx;
		const yRaw = (lat - this.originLat) / this.dy;

		// Check y bounds (works for both positive and negative dy)
		if (yRaw < 0 || yRaw >= this.ny) {
			return null;
		}

		// Check x bounds
		if (!this.longitudeWrap) {
			if (xRaw < 0 || xRaw >= this.nx) {
				return null;
			}
		} else if (xRaw < 0) {
			// Just west of an origin that lies east of -180 (e.g. meteofrance_wave):
			// the cell between the last column and column 0
			xRaw += 360 / Math.abs(this.dx);
		}

		const y = Math.floor(yRaw);
		const yFraction = yRaw - y;

		// small visual hack for "incomplete" icon global grids
		// compare: https://github.com/open-meteo/weather-map-layer/pull/148#discussion_r2681391084
		const x = Math.min(Math.floor(xRaw), this.nx - 1);
		const cellSteps = this.wrapLastCellDouble && xRaw >= this.nx - 1 ? 2 : 1;
		// From the same quotient as `x`: a separate modulo can round to the other
		// side of a node and pair its index with the fraction of the cell before
		const xFraction = (xRaw - x) / cellSteps;

		return { x, y, xFraction, yFraction };
	}

	getLinearInterpolatedValue(values: Float32Array, lat: number, lon: number): number {
		return this.getInterpolatedValue(values, lat, lon, 'linear');
	}

	getLinearInterpolatedDirection(values: Float32Array, lat: number, lon: number): number {
		const cell = this.locate(lat, lon);
		if (!cell) {
			return NaN;
		}
		return interpolateLinearAngle(
			values,
			cell.x,
			cell.y,
			cell.xFraction,
			cell.yFraction,
			this.nx,
			this.longitudeWrap
		);
	}

	getInterpolatedValue(
		values: Float32Array,
		lat: number,
		lon: number,
		method: InterpolationMethod
	): number {
		const cell = this.locate(lat, lon);
		if (!cell) {
			return NaN;
		}
		return this.interpolate(values, cell.x, cell.y, cell.xFraction, cell.yFraction, method);
	}

	/**
	 * A mercator tile's pixel centres share their longitude down a column and
	 * their latitude along a row, so every column and row of pixels is located
	 * in the grid once and a pixel is left with the interpolation alone. The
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
		const raster = new Float64Array(tileSize * tileSize).fill(NaN);

		// `locate` treats the two axes on their own, so a coordinate on the grid's
		// origin stands in for the axis that is not being asked about
		const columns = new Int32Array(tileSize).fill(-1);
		const xFractions = new Float64Array(tileSize);
		for (let j = 0; j < tileSize; j++) {
			const cell = this.locate(this.originLat, tile2lon(x + (j + 0.5) / tileSize, z));
			if (!cell) continue;
			columns[j] = cell.x;
			xFractions[j] = cell.xFraction;
		}

		for (let i = 0; i < tileSize; i++) {
			const cell = this.locate(tile2lat(y + (i + 0.5) / tileSize, z), this.originLon);
			if (!cell) continue;
			const offset = i * tileSize;
			for (let j = 0; j < tileSize; j++) {
				if (columns[j] < 0) continue;
				raster[offset + j] = this.interpolate(
					values,
					columns[j],
					cell.y,
					xFractions[j],
					cell.yFraction,
					method
				);
			}
		}
		return raster;
	}

	/** The value at a located cell (see `locate`) with the requested method. */
	private interpolate(
		values: Float32Array,
		x: number,
		y: number,
		xFraction: number,
		yFraction: number,
		method: InterpolationMethod
	): number {
		switch (method) {
			// 'nearest' returns the value of the closest grid node (round), centred on the node exactly like the
			// interpolating methods. Flooring would offset every cell by half a
			// cell up/right (RegularGrid.swift registers values at lonMin+i*dx).
			case 'nearest':
				return interpolateNearest(
					values,
					x,
					y,
					xFraction,
					yFraction,
					this.nx,
					this.ny,
					this.longitudeWrap
				);
			case 'cubic':
				return interpolateCubic(
					values,
					x,
					y,
					xFraction,
					yFraction,
					this.nx,
					this.ny,
					this.longitudeWrap
				);
			case 'monotone':
				return interpolateMonotone(
					values,
					x,
					y,
					xFraction,
					yFraction,
					this.nx,
					this.ny,
					this.longitudeWrap
				);
			case 'linear':
				return interpolateLinear(values, x, y, xFraction, yFraction, this.nx, this.longitudeWrap);
			default: {
				// Exhaustiveness check; also throws at runtime for untyped callers.
				const _exhaustive: never = method;
				throw new Error(`Unknown interpolation method: ${_exhaustive}`);
			}
		}
	}

	getBounds(): Bounds {
		return this.bounds;
	}

	getBoundaryPolygon(): Array<[number, number]> {
		// `bounds` sit one cell beyond the last data point on the side the step walks
		// towards (origin + d · count), whereas the origin side is the first data
		// point. Pull that end side in by one cell so the outline hugs the rendered
		// data instead of leaving a one-cell seam — which side that is depends on the
		// sign of the step (e.g. cams_europe stores rows north-to-south, dy < 0).
		const [minLon, minLat, maxLon, maxLat] = this.bounds;
		const west = this.dx >= 0 ? minLon : minLon + Math.abs(this.dx);
		const east = this.dx >= 0 ? maxLon - this.dx : maxLon;
		const south = this.dy >= 0 ? minLat : minLat + Math.abs(this.dy);
		const north = this.dy >= 0 ? maxLat - this.dy : maxLat;
		return [
			[west, south],
			[east, south],
			[east, north],
			[west, north],
			[west, south]
		];
	}

	getCellPolygon(lat: number, lon: number): Array<[number, number]> | null {
		const cell = this.locate(lat, lon);
		if (!cell) return null;
		const { x, y, xFraction, yFraction } = cell;

		// The node `interpolateNearest` reads, and the extent in grid steps from
		// the origin over which it keeps reading it: halfway to the neighbouring
		// nodes, except at the grid's edge, where `locate` admits nothing before
		// the first node but up to a whole step past the last (nearest sampling
		// clamps there).
		const yi = yFraction >= 0.5 ? Math.min(y + 1, this.ny - 1) : y;
		const yLo = yi === 0 ? 0 : yi - 0.5;
		const yHi = yi === this.ny - 1 ? this.ny : yi + 0.5;

		let xi = xFraction >= 0.5 ? x + 1 : x;
		if (xi >= this.nx && !this.longitudeWrap) xi = this.nx - 1;
		let xLo = xi - 0.5;
		let xHi = xi + 0.5;
		if (!this.longitudeWrap) {
			if (xi === 0) xLo = 0;
			if (xi === this.nx - 1) xHi = this.nx;
		} else if (this.wrapLastCellDouble) {
			// Stored one node short of the seam, the last node and the seam node
			// (index 0, read as `nx` from this side) are two steps apart and split
			// the gap between them
			if (xi === this.nx - 1) xHi = this.nx;
			if (xi === this.nx) {
				xLo = this.nx;
				xHi = this.nx + 1.5;
			}
			if (xi === 0) xLo = -1;
		}

		// dx/dy may be negative (rows stored north-to-south), so order the corners
		let lonA = this.originLon + xLo * this.dx;
		let lonB = this.originLon + xHi * this.dx;
		if (this.longitudeWrap) {
			// The cell on the same turn as `lon`
			const turn = 360 * Math.round((lon - (lonA + lonB) / 2) / 360);
			lonA += turn;
			lonB += turn;
		}
		const latA = this.originLat + yLo * this.dy;
		const latB = this.originLat + yHi * this.dy;
		const west = Math.min(lonA, lonB);
		const east = Math.max(lonA, lonB);
		// The cells of a node row on a pole would otherwise reach past it
		const south = Math.max(Math.min(latA, latB), -90);
		const north = Math.min(Math.max(latA, latB), 90);
		return [
			[west, south],
			[east, south],
			[east, north],
			[west, north],
			[west, south]
		];
	}

	getCenter(): { lng: number; lat: number } {
		if (!this.center) {
			this.center = {
				lng: this.originLon + this.dx * (this.nx * 0.5),
				lat: this.originLat + this.dy * (this.ny * 0.5)
			};
		}
		return this.center;
	}

	getCoveringRanges(south: number, west: number, north: number, east: number): DimensionRange[] {
		// Convert geographic bounds to floating-point grid indices
		const yFromSouth = (south - this.originLat) / this.dy;
		const yFromNorth = (north - this.originLat) / this.dy;
		const xFromWest = (west - this.originLon) / this.dx;
		const xFromEast = (east - this.originLon) / this.dx;

		// Use min/max on grid indices (not geographic coordinates) to handle both positive and negative dx/dy
		const minY = Math.max(Math.floor(Math.min(yFromSouth, yFromNorth)) - 1, 0);
		const maxY = Math.min(Math.ceil(Math.max(yFromSouth, yFromNorth)) + 1, this.ny);
		const minX = Math.max(Math.floor(Math.min(xFromWest, xFromEast)) - 1, 0);
		const maxX = Math.min(Math.ceil(Math.max(xFromWest, xFromEast)) + 1, this.nx);

		return [
			{ start: minY, end: maxY },
			{ start: minX, end: maxX }
		];
	}

	forEachPoint(callback: (point: GridPoint) => void | false, bounds?: Bounds): void {
		let jStart = 0,
			jEnd = this.ny,
			iStart = 0,
			iEnd = this.nx;

		if (bounds) {
			const [minLon, minLat, maxLon, maxLat] = bounds;
			const yFromMinLat = (minLat - this.originLat) / this.dy;
			const yFromMaxLat = (maxLat - this.originLat) / this.dy;
			jStart = Math.max(0, Math.floor(Math.min(yFromMinLat, yFromMaxLat)));
			jEnd = Math.min(this.ny, Math.ceil(Math.max(yFromMinLat, yFromMaxLat)) + 1);
			if (!this.longitudeWrap) {
				const xFromMinLon = (minLon - this.originLon) / this.dx;
				const xFromMaxLon = (maxLon - this.originLon) / this.dx;
				iStart = Math.max(0, Math.floor(Math.min(xFromMinLon, xFromMaxLon)));
				iEnd = Math.min(this.nx, Math.ceil(Math.max(xFromMinLon, xFromMaxLon)) + 1);
			}
		}

		for (let j = jStart; j < jEnd; j++) {
			const lat = this.originLat + this.dy * j;
			for (let i = iStart; i < iEnd; i++) {
				const lon = this.originLon + this.dx * i;
				const result = callback({ index: j * this.nx + i, lat, lon });
				if (result === false) return;
			}
		}
	}
}
