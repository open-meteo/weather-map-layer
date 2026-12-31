import {
	degreesToRadians,
	lat2tile,
	lon2tile,
	radiansToDegrees,
	tile2lat,
	tile2lon
} from '../utils/math';

import type {
	LAEAProjectionData,
	LCCProjectionData,
	ProjectionData,
	RotatedLatLonProjectionData,
	StereographicProjectionData
} from '../types';

export function createProjection(opts: ProjectionData): Projection {
	switch (opts.name) {
		case 'StereographicProjection':
			return new StereographicProjection(opts);
		case 'RotatedLatLonProjection':
			return new RotatedLatLonProjection(opts);
		case 'LambertConformalConicProjection':
			return new LambertConformalConicProjection(opts);
		case 'LambertAzimuthalEqualAreaProjection':
			return new LambertAzimuthalEqualAreaProjection(opts);
		default: {
			// This ensures exhaustiveness checking
			const _exhaustive: never = opts;
			throw new Error(`Unknown projection: ${_exhaustive}`);
		}
	}
}

export interface Projection {
	forward(latitude: number, longitude: number): [x: number, y: number];
	reverse(x: number, y: number): [latitude: number, longitude: number];

	/**
	 * `forward` in three steps, for the points of a lattice of latitudes and
	 * longitudes such as the pixel centres of a mercator tile: the part of the
	 * projection that only depends on the latitude, the part that only depends
	 * on the longitude, and what combines the two into a position. The first
	 * two each write two numbers to `out` from index `at` on, once per row and
	 * per column of the lattice. `forwardTerms` takes the four and writes x and
	 * y to `out`, which leaves a point with little or no trigonometry. The
	 * steps repeat the arithmetic of `forward` operation by operation, so both
	 * give the same position to the last bit.
	 */
	latitudeTerms(latitude: number, out: Float64Array, at: number): void;
	longitudeTerms(longitude: number, out: Float64Array, at: number): void;
	forwardTerms(
		latitudeTerm0: number,
		latitudeTerm1: number,
		longitudeTerm0: number,
		longitudeTerm1: number,
		out: Float64Array
	): void;
}

export class MercatorProjection implements Projection {
	forward(latitude: number, longitude: number): [x: number, y: number] {
		const x = lon2tile(longitude, 0);
		const y = lat2tile(latitude, 0);
		return [x, y];
	}

	latitudeTerms(latitude: number, out: Float64Array, at: number): void {
		out[at] = lat2tile(latitude, 0);
		out[at + 1] = 0;
	}

	longitudeTerms(longitude: number, out: Float64Array, at: number): void {
		out[at] = lon2tile(longitude, 0);
		out[at + 1] = 0;
	}

	forwardTerms(
		y: number,
		_latitudeTerm1: number,
		x: number,
		_longitudeTerm1: number,
		out: Float64Array
	): void {
		out[0] = x;
		out[1] = y;
	}

	reverse(x: number, y: number): [latitude: number, longitude: number] {
		const lon = tile2lon(x, 0);
		const lat = tile2lat(y, 0);
		return [lat, lon];
	}
}

export class RotatedLatLonProjection implements Projection {
	θ: number;
	ϕ: number;
	// forward()/reverse() run per pixel; θ and ϕ are constant, so pre-compute
	// their trig once here instead of recomputing ~12 sin/cos per call.
	cosθ: number;
	sinθ: number;
	cosϕ: number;
	sinϕ: number;

	constructor(projectionData: RotatedLatLonProjectionData) {
		this.θ = degreesToRadians(90 + projectionData.rotatedLat);
		this.ϕ = degreesToRadians(projectionData.rotatedLon);
		this.cosθ = Math.cos(this.θ);
		this.sinθ = Math.sin(this.θ);
		this.cosϕ = Math.cos(this.ϕ);
		this.sinϕ = Math.sin(this.ϕ);
	}

	forward(latitude: number, longitude: number): [x: number, y: number] {
		const lon = degreesToRadians(longitude);
		const lat = degreesToRadians(latitude);

		const x1 = Math.cos(lon) * Math.cos(lat);
		const y1 = Math.sin(lon) * Math.cos(lat);
		const z1 = Math.sin(lat);

		const x2 = this.cosθ * this.cosϕ * x1 + this.cosθ * this.sinϕ * y1 + this.sinθ * z1;
		const y2 = -this.sinϕ * x1 + this.cosϕ * y1;
		const z2 = -this.sinθ * this.cosϕ * x1 - this.sinθ * this.sinϕ * y1 + this.cosθ * z1;

		const x = -1 * radiansToDegrees(Math.atan2(y2, x2));
		const y = -1 * radiansToDegrees(Math.asin(z2));

		return [x, y];
	}

	latitudeTerms(latitude: number, out: Float64Array, at: number): void {
		const lat = degreesToRadians(latitude);
		out[at] = Math.cos(lat);
		out[at + 1] = Math.sin(lat);
	}

	longitudeTerms(longitude: number, out: Float64Array, at: number): void {
		const lon = degreesToRadians(longitude);
		out[at] = Math.cos(lon);
		out[at + 1] = Math.sin(lon);
	}

	forwardTerms(
		cosLat: number,
		sinLat: number,
		cosLon: number,
		sinLon: number,
		out: Float64Array
	): void {
		const x1 = cosLon * cosLat;
		const y1 = sinLon * cosLat;
		const z1 = sinLat;

		const x2 = this.cosθ * this.cosϕ * x1 + this.cosθ * this.sinϕ * y1 + this.sinθ * z1;
		const y2 = -this.sinϕ * x1 + this.cosϕ * y1;
		const z2 = -this.sinθ * this.cosϕ * x1 - this.sinθ * this.sinϕ * y1 + this.cosθ * z1;

		out[0] = -1 * radiansToDegrees(Math.atan2(y2, x2));
		out[1] = -1 * radiansToDegrees(Math.asin(z2));
	}

	reverse(x: number, y: number): [latitude: number, longitude: number] {
		const lon1 = degreesToRadians(x);
		const lat1 = degreesToRadians(y);

		// quick solution without conversion in cartesian space
		const lat2 =
			-1 * Math.asin(this.cosθ * Math.sin(lat1) - Math.cos(lon1) * this.sinθ * Math.cos(lat1));
		const lon2 =
			-1 *
			(Math.atan2(Math.sin(lon1), Math.tan(lat1) * this.sinθ + Math.cos(lon1) * this.cosθ) -
				this.ϕ);

		const lon = ((radiansToDegrees(lon2) + 180) % 360) - 180;
		const lat = radiansToDegrees(lat2);

		return [lat, lon];
	}
}

export class LambertConformalConicProjection implements Projection {
	ρ0;
	F;
	n;
	λ0;
	R = 6370.997; // Radius of the Earth

	constructor(projectionData: LCCProjectionData) {
		const λ0_dec = projectionData.λ0;
		const ϕ0_dec = projectionData.ϕ0;
		const ϕ1_dec = projectionData.ϕ1;
		const ϕ2_dec = projectionData.ϕ2;
		const radius = projectionData.radius;

		this.λ0 = degreesToRadians((((λ0_dec as number) + 180) % 360) - 180);
		const ϕ0 = degreesToRadians(ϕ0_dec as number);
		const ϕ1 = degreesToRadians(ϕ1_dec as number);
		const ϕ2 = degreesToRadians(ϕ2_dec as number);

		if (ϕ1 == ϕ2) {
			this.n = Math.sin(ϕ1);
		} else {
			this.n =
				Math.log(Math.cos(ϕ1) / Math.cos(ϕ2)) /
				Math.log(Math.tan(Math.PI / 4 + ϕ2 / 2) / Math.tan(Math.PI / 4 + ϕ1 / 2));
		}
		this.F = (Math.cos(ϕ1) * Math.pow(Math.tan(Math.PI / 4 + ϕ1 / 2), this.n)) / this.n;
		this.ρ0 = this.F / Math.pow(Math.tan(Math.PI / 4 + ϕ0 / 2), this.n);

		if (radius) {
			this.R = radius;
		}
	}

	forward(latitude: number, longitude: number): [x: number, y: number] {
		const ϕ = degreesToRadians(latitude);
		const λ = degreesToRadians(longitude);
		// If (λ - λ0) exceeds the range:±: 180°, 360° should be added or subtracted.
		const θ = this.n * (λ - this.λ0);

		const p = this.F / Math.pow(Math.tan(Math.PI / 4 + ϕ / 2), this.n);
		const x = this.R * p * Math.sin(θ);
		const y = this.R * (this.ρ0 - p * Math.cos(θ));
		return [x, y];
	}

	latitudeTerms(latitude: number, out: Float64Array, at: number): void {
		const ϕ = degreesToRadians(latitude);
		out[at] = this.F / Math.pow(Math.tan(Math.PI / 4 + ϕ / 2), this.n);
		out[at + 1] = 0;
	}

	longitudeTerms(longitude: number, out: Float64Array, at: number): void {
		const λ = degreesToRadians(longitude);
		// If (λ - λ0) exceeds the range:±: 180°, 360° should be added or subtracted.
		const θ = this.n * (λ - this.λ0);
		out[at] = Math.sin(θ);
		out[at + 1] = Math.cos(θ);
	}

	forwardTerms(
		p: number,
		_latitudeTerm1: number,
		sinθ: number,
		cosθ: number,
		out: Float64Array
	): void {
		out[0] = this.R * p * sinθ;
		out[1] = this.R * (this.ρ0 - p * cosθ);
	}

	reverse(x: number, y: number): [latitude: number, longitude: number] {
		const x_scaled = x / this.R;
		const y_scaled = y / this.R;

		const θ =
			this.n >= 0
				? Math.atan2(x_scaled, this.ρ0 - y_scaled)
				: Math.atan2(-1 * x_scaled, y_scaled - this.ρ0);
		const ρ =
			(this.n > 0 ? 1 : -1) * Math.sqrt(Math.pow(x_scaled, 2) + Math.pow(this.ρ0 - y_scaled, 2));

		const ϕ_rad = 2 * Math.atan(Math.pow(this.F / ρ, 1 / this.n)) - Math.PI / 2;
		const λ_rad = this.λ0 + θ / this.n;

		const λ = radiansToDegrees(λ_rad);

		const lat = radiansToDegrees(ϕ_rad);
		const lon = λ > 180 ? λ - 360 : λ;

		return [lat, lon];
	}
}

export class LambertAzimuthalEqualAreaProjection implements Projection {
	λ0;
	ϕ1;
	sinϕ1: number; // Sine of central latitude (constant — see StereographicProjection)
	cosϕ1: number; // Cosine of central latitude
	R = 6371229; // Radius of the Earth

	constructor(projectionData: LAEAProjectionData) {
		const λ0_dec = projectionData.λ0 as number;
		const ϕ1_dec = projectionData.ϕ1 as number;
		const radius = projectionData.radius;
		this.λ0 = degreesToRadians(λ0_dec);
		this.ϕ1 = degreesToRadians(ϕ1_dec);
		this.sinϕ1 = Math.sin(this.ϕ1);
		this.cosϕ1 = Math.cos(this.ϕ1);
		if (radius) {
			this.R = radius;
		}
	}

	forward(latitude: number, longitude: number): [x: number, y: number] {
		const λ = degreesToRadians(longitude);
		const ϕ = degreesToRadians(latitude);

		const k = Math.sqrt(
			2 / (1 + this.sinϕ1 * Math.sin(ϕ) + this.cosϕ1 * Math.cos(ϕ) * Math.cos(λ - this.λ0))
		);

		const x = this.R * k * Math.cos(ϕ) * Math.sin(λ - this.λ0);
		const y =
			this.R * k * (this.cosϕ1 * Math.sin(ϕ) - this.sinϕ1 * Math.cos(ϕ) * Math.cos(λ - this.λ0));

		return [x, y];
	}

	latitudeTerms(latitude: number, out: Float64Array, at: number): void {
		const ϕ = degreesToRadians(latitude);
		out[at] = Math.sin(ϕ);
		out[at + 1] = Math.cos(ϕ);
	}

	longitudeTerms(longitude: number, out: Float64Array, at: number): void {
		const λ = degreesToRadians(longitude);
		out[at] = Math.sin(λ - this.λ0);
		out[at + 1] = Math.cos(λ - this.λ0);
	}

	forwardTerms(sinϕ: number, cosϕ: number, sinΔλ: number, cosΔλ: number, out: Float64Array): void {
		const k = Math.sqrt(2 / (1 + this.sinϕ1 * sinϕ + this.cosϕ1 * cosϕ * cosΔλ));

		out[0] = this.R * k * cosϕ * sinΔλ;
		out[1] = this.R * k * (this.cosϕ1 * sinϕ - this.sinϕ1 * cosϕ * cosΔλ);
	}

	reverse(x: number, y: number): [latitude: number, longitude: number] {
		x = x / this.R;
		y = y / this.R;
		const ρ = Math.sqrt(x * x + y * y);
		const c = 2 * Math.asin(0.5 * ρ);
		const ϕ = Math.asin(Math.cos(c) * this.sinϕ1 + (y * Math.sin(c) * this.cosϕ1) / ρ);
		const λ =
			this.λ0 +
			Math.atan((x * Math.sin(c)) / (ρ * this.cosϕ1 * Math.cos(c) - y * this.sinϕ1 * Math.sin(c)));

		const lat = radiansToDegrees(ϕ);
		const lon = radiansToDegrees(λ);

		return [lat, lon];
	}
}

export class StereographicProjection implements Projection {
	λ0: number; // Central longitude
	sinϕ1: number; // Sinus of central latitude
	cosϕ1: number; // Cosine of central latitude
	R = 6371229; // Radius of Earth

	constructor(projectionData: StereographicProjectionData) {
		this.λ0 = degreesToRadians(projectionData.longitude);
		this.sinϕ1 = Math.sin(degreesToRadians(projectionData.latitude));
		this.cosϕ1 = Math.cos(degreesToRadians(projectionData.latitude));
		if (projectionData.radius) {
			this.R = projectionData.radius;
		}
	}

	forward(latitude: number, longitude: number): [x: number, y: number] {
		const ϕ = degreesToRadians(latitude);
		const λ = degreesToRadians(longitude);
		const k =
			(2 * this.R) /
			(1 + this.sinϕ1 * Math.sin(ϕ) + this.cosϕ1 * Math.cos(ϕ) * Math.cos(λ - this.λ0));
		const x = k * Math.cos(ϕ) * Math.sin(λ - this.λ0);
		const y = k * (this.cosϕ1 * Math.sin(ϕ) - this.sinϕ1 * Math.cos(ϕ) * Math.cos(λ - this.λ0));
		return [x, y];
	}

	latitudeTerms(latitude: number, out: Float64Array, at: number): void {
		const ϕ = degreesToRadians(latitude);
		out[at] = Math.sin(ϕ);
		out[at + 1] = Math.cos(ϕ);
	}

	longitudeTerms(longitude: number, out: Float64Array, at: number): void {
		const λ = degreesToRadians(longitude);
		out[at] = Math.sin(λ - this.λ0);
		out[at + 1] = Math.cos(λ - this.λ0);
	}

	forwardTerms(sinϕ: number, cosϕ: number, sinΔλ: number, cosΔλ: number, out: Float64Array): void {
		const k = (2 * this.R) / (1 + this.sinϕ1 * sinϕ + this.cosϕ1 * cosϕ * cosΔλ);
		out[0] = k * cosϕ * sinΔλ;
		out[1] = k * (this.cosϕ1 * sinϕ - this.sinϕ1 * cosϕ * cosΔλ);
	}

	reverse(x: number, y: number): [latitude: number, longitude: number] {
		const p = Math.sqrt(x * x + y * y);
		const c = 2 * Math.atan2(p, 2 * this.R);
		const ϕ = Math.asin(Math.cos(c) * this.sinϕ1 + (y * Math.sin(c) * this.cosϕ1) / p);
		const λ =
			this.λ0 +
			Math.atan2(x * Math.sin(c), p * this.cosϕ1 * Math.cos(c) - y * this.sinϕ1 * Math.sin(c));

		const lat = radiansToDegrees(ϕ);
		const lon = radiansToDegrees(λ);

		return [lat, lon];
	}
}
