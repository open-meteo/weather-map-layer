import { tile2lat, tile2lon } from '../utils/math';

import { GridInterface, GridPoint } from './interface';
import {
	interpolateCubic,
	interpolateLinear,
	interpolateLinearAngle,
	interpolateMonotone,
	interpolateNearest
} from './interpolations';
import { Projection, createProjection } from './projections';

import {
	Bounds,
	Center,
	DimensionRange,
	InterpolationMethod,
	ProjectionGridFromBounds,
	ProjectionGridFromGeographicOrigin,
	ProjectionGridFromProjectedOrigin
} from '../types';

export class ProjectionGrid implements GridInterface {
	private projection: Projection;

	// origin in projected coordinates
	private origin: [x: number, y: number];
	private dx: number; //meters
	private dy: number; //meters

	// minX and minY are the same as origin[0] and origin[1], if the grid is not "reduced" via the ranges
	private minX: number;
	private minY: number;
	private nx: number;
	private ny: number;

	private bounds?: Bounds;
	private center?: { lng: number; lat: number };

	constructor(
		data:
			| ProjectionGridFromBounds
			| ProjectionGridFromProjectedOrigin
			| ProjectionGridFromGeographicOrigin,
		ranges: DimensionRange[] | null = null
	) {
		if (!ranges) {
			ranges = [
				{ start: 0, end: data.ny },
				{ start: 0, end: data.nx }
			];
		}

		this.nx = ranges[1].end - ranges[1].start;
		this.ny = ranges[0].end - ranges[0].start;

		switch (data.type) {
			case 'projectedFromBounds': {
				this.projection = createProjection(data.projection);
				const sw = this.projection.forward(data.latitude[0], data.longitude[0]);
				const ne = this.projection.forward(data.latitude[1], data.longitude[1]);
				this.origin = sw;
				this.dx = (ne[0] - sw[0]) / (data.nx - 1);
				this.dy = (ne[1] - sw[1]) / (data.ny - 1);
				break;
			}
			case 'projectedFromGeographicOrigin': {
				this.projection = createProjection(data.projection);
				this.origin = this.projection.forward(data.latitude, data.longitude);
				this.dx = data.dx;
				this.dy = data.dy;
				break;
			}
			case 'projectedFromProjectedOrigin': {
				this.projection = createProjection(data.projection);
				this.origin = [data.longitudeProjectionOrigin, data.latitudeProjectionOrigin];
				this.dx = data.dx;
				this.dy = data.dy;
				break;
			}
			default: {
				// This ensures exhaustiveness checking
				const _exhaustive: never = data;
				throw new Error(`Unknown projection: ${_exhaustive}`);
			}
		}

		this.minX = this.origin[0] + this.dx * ranges[1].start;
		this.minY = this.origin[1] + this.dy * ranges[0].start;
	}

	getLinearInterpolatedValue(values: Float32Array, lat: number, lon: number): number {
		return this.getInterpolatedValue(values, lat, lon, 'linear');
	}

	getLinearInterpolatedDirection(values: Float32Array, lat: number, lon: number): number {
		const idx = this.findPointInterpolated(lat, lon);
		return interpolateLinearAngle(values, idx.x, idx.y, idx.xFraction, idx.yFraction, this.nx);
	}

	getInterpolatedValue(
		values: Float32Array,
		lat: number,
		lon: number,
		method: InterpolationMethod
	): number {
		const idx = this.findPointInterpolated(lat, lon);
		return this.interpolate(values, idx.x, idx.y, idx.xFraction, idx.yFraction, method);
	}

	/**
	 * A mercator tile's pixel centres share their longitude down a column and
	 * their latitude along a row, so the projection's work on either is done
	 * once per column and row (see `Projection.latitudeTerms`) and a pixel is
	 * left with combining the two. The values are those of
	 * `getInterpolatedValue` at the pixel centres.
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
		const projection = this.projection;

		const columnTerms = new Float64Array(2 * tileSize);
		for (let j = 0; j < tileSize; j++) {
			projection.longitudeTerms(tile2lon(x + (j + 0.5) / tileSize, z), columnTerms, 2 * j);
		}

		const rowTerms = new Float64Array(2);
		const position = new Float64Array(2);
		for (let i = 0; i < tileSize; i++) {
			projection.latitudeTerms(tile2lat(y + (i + 0.5) / tileSize, z), rowTerms, 0);
			const offset = i * tileSize;
			for (let j = 0; j < tileSize; j++) {
				projection.forwardTerms(
					rowTerms[0],
					rowTerms[1],
					columnTerms[2 * j],
					columnTerms[2 * j + 1],
					position
				);
				// The cell and its fractions as `findPointInterpolated` has them
				const xGrid = (position[0] - this.minX) / this.dx;
				const yGrid = (position[1] - this.minY) / this.dy;
				if (!(xGrid >= 0 && xGrid < this.nx && yGrid >= 0 && yGrid < this.ny)) continue;
				raster[offset + j] = this.interpolate(
					values,
					Math.floor(xGrid),
					Math.floor(yGrid),
					xGrid - Math.floor(xGrid),
					yGrid - Math.floor(yGrid),
					method
				);
			}
		}
		return raster;
	}

	/** The value at a cell (see `findPointInterpolated`) with the requested method. */
	private interpolate(
		values: Float32Array,
		x: number,
		y: number,
		xFraction: number,
		yFraction: number,
		method: InterpolationMethod
	): number {
		switch (method) {
			// 'nearest' returns the value of the closest grid node.
			case 'nearest':
				return interpolateNearest(values, x, y, xFraction, yFraction, this.nx, this.ny);
			case 'cubic':
				return interpolateCubic(values, x, y, xFraction, yFraction, this.nx, this.ny);
			case 'monotone':
				return interpolateMonotone(values, x, y, xFraction, yFraction, this.nx, this.ny);
			case 'linear':
				return interpolateLinear(values, x, y, xFraction, yFraction, this.nx);
			default: {
				// Exhaustiveness check; also throws at runtime for untyped callers.
				const _exhaustive: never = method;
				throw new Error(`Unknown interpolation method: ${_exhaustive}`);
			}
		}
	}

	getBounds(): Bounds {
		if (!this.bounds) {
			const borderPoints = this.getProjectedBorderPoints();
			this.bounds = this.calculateGeographicBounds(borderPoints);
		}
		return this.bounds;
	}

	getCenter(): { lng: number; lat: number } {
		if (!this.center) {
			const bounds = this.getBounds();
			this.center = this.getCenterFromBounds(bounds);
		}
		return this.center;
	}

	getCoveringRanges(south: number, west: number, north: number, east: number): DimensionRange[] {
		const dx = this.dx;
		const dy = this.dy;
		const nx = this.nx;
		const ny = this.ny;

		let xPrecision, yPrecision;
		if (String(dx).split('.')[1]) {
			xPrecision = String(dx).split('.')[1].length;
			yPrecision = String(dy).split('.')[1].length;
		} else {
			xPrecision = 2;
			yPrecision = 2;
		}

		let [s, w, n, e] = getProjectedBounds(this.projection, [south, west, north, east]);

		// round to nearest grid point + / - 1
		s = Number((s - (s % dy)).toFixed(yPrecision));
		w = Number((w - (w % dx)).toFixed(xPrecision));
		n = Number((n - (n % dy) + dy).toFixed(yPrecision));
		e = Number((e - (e % dx) + dx).toFixed(xPrecision));

		const originX = this.origin[0];
		const originY = this.origin[1];

		let minX: number, minY: number, maxX: number, maxY: number;

		if (dx > 0) {
			minX = Math.min(Math.max(Math.floor((w - originX) / dx - 1), 0), nx);
			maxX = Math.max(Math.min(Math.ceil((e - originX) / dx + 1), nx), 0);
		} else {
			minX = Math.min(Math.max(Math.floor((e - originX) / dx - 1), 0), nx);
			maxX = Math.max(Math.min(Math.ceil((w - originX) / dx + 1), nx), 0);
		}

		if (dy > 0) {
			minY = Math.min(Math.max(Math.floor((s - originY) / dy - 1), 0), ny);
			maxY = Math.max(Math.min(Math.ceil((n - originY) / dy + 1), ny), 0);
		} else {
			minY = Math.min(Math.max(Math.floor((n - originY) / dy - 1), 0), ny);
			maxY = Math.max(Math.min(Math.ceil((s - originY) / dy + 1), ny), 0);
		}
		const ranges = [
			{ start: minY, end: maxY },
			{ start: minX, end: maxX }
		];
		return ranges;
	}

	findPointInterpolated(lat: number, lon: number) {
		const [xPos, yPos] = this.projection.forward(lat, lon);

		const x = (xPos - this.minX) / this.dx;
		const y = (yPos - this.minY) / this.dy;

		const xFraction = x - Math.floor(x);
		const yFraction = y - Math.floor(y);

		if (x < 0 || x >= this.nx || y < 0 || y >= this.ny) {
			return { x: NaN, y: NaN, xFraction: 0, yFraction: 0 };
		}
		return { x: Math.floor(x), y: Math.floor(y), xFraction, yFraction };
	}

	/**
	 * Traces the grid's outer edge through the projection, returning a closed
	 * `[lon, lat]` ring that follows the true (curved) domain boundary rather than
	 * the axis-aligned bounding box. Each edge is sampled at up to
	 * `maxPointsPerEdge` points so the curvature is captured without emitting one
	 * vertex per grid column/row.
	 *
	 * The ring spans `nx * dx` — one step past the last grid node, like
	 * getBounds() and the regular grid — matching the sampled coverage
	 * (`findPointInterpolated` accepts `0 <= x < nx`, which nearest sampling
	 * fills entirely). A node-rectangle ring sat one full cell inside the
	 * rendered data on the max-x/max-y sides.
	 */
	getBoundaryPolygon(maxPointsPerEdge = 64): Array<[number, number]> {
		const { ring, add } = this.ringBuilder();

		const xEnd = this.minX + this.nx * this.dx;
		const yEnd = this.minY + this.ny * this.dy;
		const stepX = Math.max(1, Math.ceil(this.nx / maxPointsPerEdge));
		const stepY = Math.max(1, Math.ceil(this.ny / maxPointsPerEdge));

		// Walk the perimeter counter-clockwise: bottom → right → top → left.
		for (let i = 0; i < this.nx; i += stepX) add(this.minX + i * this.dx, this.minY);
		for (let j = 0; j < this.ny; j += stepY) add(xEnd, this.minY + j * this.dy);
		for (let i = this.nx; i > 0; i -= stepX) add(this.minX + i * this.dx, yEnd);
		for (let j = this.ny; j > 0; j -= stepY) add(this.minX, this.minY + j * this.dy);
		add(this.minX, this.minY); // close the ring
		return ring;
	}

	getCellPolygon(lat: number, lon: number): Array<[number, number]> | null {
		const idx = this.findPointInterpolated(lat, lon);
		if (!isFinite(idx.x)) return null;

		// The node `interpolateNearest` reads and its extent in grid steps, with
		// the same edge handling as the regular grid: nothing before the first
		// node, a whole step past the last
		const xi = Math.min(idx.xFraction >= 0.5 ? idx.x + 1 : idx.x, this.nx - 1);
		const yi = Math.min(idx.yFraction >= 0.5 ? idx.y + 1 : idx.y, this.ny - 1);
		const xLo = xi === 0 ? 0 : xi - 0.5;
		const xHi = xi === this.nx - 1 ? this.nx : xi + 0.5;
		const yLo = yi === 0 ? 0 : yi - 0.5;
		const yHi = yi === this.ny - 1 ? this.ny : yi + 0.5;

		// A rectangle in projected space; a cell is small enough for its edges to
		// be drawn straight after reprojection
		const { ring, add } = this.ringBuilder(lon);
		const at = (xStep: number, yStep: number): void =>
			add(this.minX + xStep * this.dx, this.minY + yStep * this.dy);
		at(xLo, yLo);
		at(xHi, yLo);
		at(xHi, yHi);
		at(xLo, yHi);
		at(xLo, yLo);
		// A cell containing a pole: going round it, the unwrapped longitudes
		// return a whole turn off where they started, so the ring closes over
		// the pole instead
		if (Math.abs(ring[4][0] - ring[0][0]) > 180) {
			const poleLat = ring[0][1] > 0 ? 90 : -90;
			ring.push([ring[4][0], poleLat], [ring[0][0], poleLat], ring[0]);
		}
		return ring;
	}

	/**
	 * Collects projected points into a `[lon, lat]` ring whose longitudes stay
	 * continuous across the antimeridian / around a pole instead of jumping
	 * ~360°: each vertex is unwrapped relative to the previous one, the first
	 * relative to `referenceLon` (normalized to [-180, 180] when omitted).
	 */
	private ringBuilder(referenceLon?: number): {
		ring: Array<[number, number]>;
		add: (projX: number, projY: number) => void;
	} {
		const ring: Array<[number, number]> = [];
		let prevLon: number | null = referenceLon ?? null;
		const add = (projX: number, projY: number): void => {
			const [lat, lonRaw] = this.projection.reverse(projX, projY);
			let lon = ((((lonRaw + 180) % 360) + 360) % 360) - 180;
			if (prevLon !== null) {
				lon -= 360 * Math.round((lon - prevLon) / 360);
			}
			prevLon = lon;
			ring.push([lon, lat]);
		};
		return { ring, add };
	}

	private getProjectedBorderPoints(): number[][] {
		const points = [];
		for (let i = 0; i < this.ny; i++) {
			points.push([this.minX, this.minY + i * this.dy]);
		}
		for (let i = 0; i < this.nx; i++) {
			points.push([this.minX + i * this.dx, this.minY + this.ny * this.dy]);
		}
		for (let i = this.ny; i >= 0; i--) {
			points.push([this.minX + this.nx * this.dx, this.minY + i * this.dy]);
		}
		for (let i = this.nx; i >= 0; i--) {
			points.push([this.minX + i * this.dx, this.minY]);
		}
		return points;
	}

	private calculateGeographicBounds(borderPoints: number[][]): Bounds {
		let minLon = 180;
		let minLat = 90;
		let maxLon = -180;
		let maxLat = -90;
		for (const borderPoint of borderPoints) {
			const borderPointLatLon = this.projection.reverse(borderPoint[0], borderPoint[1]);
			const lon = ((borderPointLatLon[1] + 180) % 360) - 180;
			const lat = borderPointLatLon[0];
			if (lat < minLat) {
				minLat = lat;
			}
			if (lat > maxLat) {
				maxLat = lat;
			}
			if (lon < minLon) {
				minLon = lon;
			}
			if (lon > maxLon) {
				maxLon = lon;
			}
		}
		return [minLon, minLat, maxLon, maxLat];
	}

	private getCenterFromBounds(bounds: Bounds): Center {
		return {
			lng: (bounds[2] - bounds[0]) / 2 + bounds[0],
			lat: (bounds[3] - bounds[1]) / 2 + bounds[1]
		};
	}

	forEachPoint(callback: (point: GridPoint) => void | false, bounds?: Bounds): void {
		for (let j = 0; j < this.ny; j++) {
			const projY = this.minY + this.dy * j;
			for (let i = 0; i < this.nx; i++) {
				const projX = this.minX + this.dx * i;
				const [lat, lon] = this.projection.reverse(projX, projY);
				if (bounds) {
					if (lat < bounds[1] || lat > bounds[3] || lon < bounds[0] || lon > bounds[2]) continue;
				}
				const result = callback({ index: j * this.nx + i, lat, lon });
				if (result === false) return;
			}
		}
	}
}

const getProjectedBounds = (
	projection: Projection,
	[south, west, north, east]: [number, number, number, number],
	resolution: number = 0.01
): [localSouth: number, localWest: number, localNorth: number, localEast: number] => {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	const updateBounds = (lat: number, lon: number) => {
		const [x, y] = projection.forward(lat, lon);
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minY = Math.min(minY, y);
		maxY = Math.max(maxY, y);
	};

	const stepsLat = Math.ceil((north - south) / resolution);
	const stepsLon = Math.ceil((east - west) / resolution);

	// West and east edge
	for (let i = 0; i <= stepsLat; i++) {
		updateBounds(north - i * resolution, east); // East edge
		updateBounds(south + i * resolution, west); // West edge
	}

	// North and south edge
	for (let i = 0; i <= stepsLon; i++) {
		updateBounds(north, west + i * resolution); // North edge
		updateBounds(south, east - i * resolution); // South edge
	}

	return [minY, minX, maxY, maxX];
};
