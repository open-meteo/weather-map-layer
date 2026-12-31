import { degreesToRadians, modPositive, radiansToDegrees, roundWithPrecision } from '../utils/math';

export const interpolateNearest = (
	values: Float32Array,
	x: number,
	y: number,
	xFraction: number,
	yFraction: number,
	nx: number,
	ny: number,
	longitudeWrap: boolean = false
): number => {
	let xi = xFraction >= 0.5 ? x + 1 : x;
	const yi = yFraction >= 0.5 ? Math.min(y + 1, ny - 1) : y;
	if (xi >= nx) xi = longitudeWrap ? xi % nx : nx - 1;
	return values[yi * nx + xi];
};

// NaN-aware bilinear over a possibly-trapezoidal cell. The bottom edge is sampled
// at fraction `xfLower`, the top edge at `xfUpper`; they are equal for a regular
// (rectangular) grid and differ on a reduced-Gaussian grid where the two rows have
// a different number of longitude points. When exactly one corner is missing it
// interpolates over the remaining triangle if the sample lies inside it, otherwise
// returns NaN; more than one missing corner is always NaN.
//
//   yUpper (xfUpper)   p2 ---- p3
//                     /       /
//   yLower (xfLower)  p0 ---- p1
export const bilinearNaNAware = (
	p0: number,
	p1: number,
	p2: number,
	p3: number,
	xfLower: number,
	xfUpper: number,
	yFraction: number
): number => {
	// Nearly every sample has its four corners, which a finite sum tells in one
	// test. Only their case is handled here, so that the function stays small
	// enough for the engine to inline into a loop over pixels: a function it
	// has to call is handed every number as an object on the heap.
	if (isFinite(p0 + p1 + p2 + p3)) {
		const w0 = (1 - xfLower) * (1 - yFraction);
		const w1 = xfLower * (1 - yFraction);
		const w2 = (1 - xfUpper) * yFraction;
		const w3 = xfUpper * yFraction;
		return roundWithPrecision(p0 * w0 + p1 * w1 + p2 * w2 + p3 * w3);
	}
	return bilinearAroundMissing(p0, p1, p2, p3, xfLower, xfUpper, yFraction);
};

/** `bilinearNaNAware` for a sample that may lack corners. */
const bilinearAroundMissing = (
	p0: number,
	p1: number,
	p2: number,
	p3: number,
	xfLower: number,
	xfUpper: number,
	yFraction: number
): number => {
	const w0 = (1 - xfLower) * (1 - yFraction);
	const w1 = xfLower * (1 - yFraction);
	const w2 = (1 - xfUpper) * yFraction;
	const w3 = xfUpper * yFraction;

	const n0 = !isFinite(p0);
	const n1 = !isFinite(p1);
	const n2 = !isFinite(p2);
	const n3 = !isFinite(p3);

	// If none are NaN → normal bilinear interpolation
	if (!n0 && !n1 && !n2 && !n3) {
		return roundWithPrecision(p0 * w0 + p1 * w1 + p2 * w2 + p3 * w3);
	}

	// Effective horizontal fraction at the sample's latitude (xfLower == xfUpper
	// on a rectangular grid, so this collapses to the single xFraction there).
	const xFraction = (1 - yFraction) * xfLower + yFraction * xfUpper;

	// --- EXACTLY ONE POINT MISSING CASES ---
	// p0 is missing → valid triangle = (p1, p2, p3)
	if (n0 && !n1 && !n2 && !n3) {
		if (xfLower < xfUpper || xFraction + yFraction < 1) return NaN; // Not in triangle
		const ws = w1 + w2 + w3;
		return roundWithPrecision((p1 * w1 + p2 * w2 + p3 * w3) / ws);
	}

	// p1 is missing → valid triangle = (p0, p2, p3)
	if (!n0 && n1 && !n2 && !n3) {
		if (xfLower > xfUpper || xFraction + 1 - yFraction > 1) return NaN; // Not in triangle
		const ws = w0 + w2 + w3;
		return roundWithPrecision((p0 * w0 + p2 * w2 + p3 * w3) / ws);
	}

	// p2 is missing → valid triangle = (p0, p1, p3)
	if (!n0 && !n1 && n2 && !n3) {
		if (xfLower > xfUpper || xFraction + 1 - yFraction < 1) return NaN; // Not in triangle
		const ws = w0 + w1 + w3;
		return roundWithPrecision((p0 * w0 + p1 * w1 + p3 * w3) / ws);
	}

	// p3 is missing → valid triangle = (p0, p1, p2)
	if (!n0 && !n1 && !n2 && n3) {
		if (xfLower < xfUpper || xFraction + yFraction > 1) return NaN; // Not in triangle
		const ws = w0 + w1 + w2;
		return roundWithPrecision((p0 * w0 + p1 * w1 + p2 * w2) / ws);
	}

	// More than 1 point missing → no valid triangle
	return NaN;
};

/**
 * The NaN-aware bilinear for an angular field in degrees. Angles cannot be
 * blended as scalars — halfway between 359° and 1° is 0°, not 180° — so each
 * corner becomes a unit vector, the two components are blended by the same
 * NaN-aware bilinear as any scalar field, and the resultant is turned back into
 * an angle. That is the circular mean, i.e. exactly what interpolating the u/v
 * components of a unit-speed wind would give.
 *
 * `Math.sin`/`Math.cos` map NaN to NaN, so both component blends see the same
 * missing corners and take the same triangle branch. The blend only has to be
 * proportional to the resultant vector — `atan2` is scale invariant — so the
 * triangle branch's weight renormalization is harmless here.
 *
 * The resultant is degenerate (zero length) only when the contributing corners
 * cancel exactly, e.g. two equally weighted corners 180° apart; there is no
 * meaningful mean direction in that case and `atan2(0, 0)` returns 0°.
 */
export const bilinearAngleNaNAware = (
	p0: number,
	p1: number,
	p2: number,
	p3: number,
	xfLower: number,
	xfUpper: number,
	yFraction: number
): number => {
	const r0 = degreesToRadians(p0);
	const r1 = degreesToRadians(p1);
	const r2 = degreesToRadians(p2);
	const r3 = degreesToRadians(p3);

	const y = bilinearNaNAware(
		Math.sin(r0),
		Math.sin(r1),
		Math.sin(r2),
		Math.sin(r3),
		xfLower,
		xfUpper,
		yFraction
	);
	const x = bilinearNaNAware(
		Math.cos(r0),
		Math.cos(r1),
		Math.cos(r2),
		Math.cos(r3),
		xfLower,
		xfUpper,
		yFraction
	);
	if (!isFinite(y) || !isFinite(x)) return NaN;

	return modPositive(radiansToDegrees(Math.atan2(y, x)), 360);
};

export const interpolateLinear = (
	values: Float32Array,
	x: number,
	y: number,
	xFraction: number,
	yFraction: number,
	nx: number,
	longitudeWrap: boolean = false
): number => {
	const index = y * nx + x;

	let nextIndex: number;
	if (longitudeWrap) {
		// For global grids, data can wrap to the other side
		nextIndex = y * nx + ((x + 1) % nx);
	} else {
		nextIndex = index + 1;
		// Right border
		if (nextIndex % nx === 0) {
			return NaN;
		}
	}

	// Bottom border
	if (index + nx > values.length) {
		return NaN;
	}

	// Rectangular cell: both edges share the same horizontal fraction.
	return bilinearNaNAware(
		values[index],
		values[nextIndex],
		values[index + nx],
		values[nextIndex + nx],
		xFraction,
		xFraction,
		yFraction
	);
};

/** `interpolateLinear` for an angular field in degrees (see `bilinearAngleNaNAware`). */
export const interpolateLinearAngle = (
	values: Float32Array,
	x: number,
	y: number,
	xFraction: number,
	yFraction: number,
	nx: number,
	longitudeWrap: boolean = false
): number => {
	const index = y * nx + x;

	let nextIndex: number;
	if (longitudeWrap) {
		// For global grids, data can wrap to the other side
		nextIndex = y * nx + ((x + 1) % nx);
	} else {
		nextIndex = index + 1;
		// Right border
		if (nextIndex % nx === 0) {
			return NaN;
		}
	}

	// Bottom border
	if (index + nx > values.length) {
		return NaN;
	}

	return bilinearAngleNaNAware(
		values[index],
		values[nextIndex],
		values[index + nx],
		values[nextIndex + nx],
		xFraction,
		xFraction,
		yFraction
	);
};

// Separable bicubic (Catmull-Rom) interpolation.
// Unlike bilinear (which is only C0 — its gradient jumps at every grid line)
// this is C1-continuous, so the faceted "staircase" kinks that become very
// visible towards the poles on regular lat/lon grids disappear.
// The 4x4 stencil is unavailable at the grid border, and cubic would smear
// values across masked (NaN) cells, so in those cases we fall back to the
// NaN-aware bilinear interpolation.
export const interpolateCubic = (
	values: Float32Array,
	x: number,
	y: number,
	xFraction: number,
	yFraction: number,
	nx: number,
	ny: number,
	longitudeWrap: boolean = false
): number => {
	// Rows y-1 .. y+2 must all exist
	if (y < 1 || y >= ny - 2) {
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	}

	// Column indices, wrapping in longitude for global grids
	let c0: number, c1: number, c2: number, c3: number;
	if (longitudeWrap) {
		c0 = (x - 1 + nx) % nx;
		c1 = x % nx;
		c2 = (x + 1) % nx;
		c3 = (x + 2) % nx;
	} else if (x < 1 || x >= nx - 2) {
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	} else {
		c0 = x - 1;
		c1 = x;
		c2 = x + 1;
		c3 = x + 2;
	}

	// Catmull-Rom (tension 0) basis weights for xFraction. All 4 rows share the
	// same xFraction, so compute the weights once and reuse them as a dot product
	// instead of re-evaluating the spline (t^2/t^3 + 6 mults) per row.
	const tx2 = xFraction * xFraction;
	const tx3 = tx2 * xFraction;
	const wx0 = 0.5 * (-tx3 + 2 * tx2 - xFraction);
	const wx1 = 0.5 * (3 * tx3 - 5 * tx2 + 2);
	const wx2 = 0.5 * (-3 * tx3 + 4 * tx2 + xFraction);
	const wx3 = 0.5 * (tx3 - tx2);

	// Interpolate each of the 4 rows in X. Track the min/max of the inner 2x2
	// cell (rows y and y+1, columns c1/c2) to clamp overshoot: Catmull-Rom can
	// ring past the local data range, which near a colour breakpoint produces
	// spurious extra bands / contour wiggles.
	// Any missing sample -> fall back to NaN-aware bilinear.
	const b0 = (y - 1) * nx;
	let p0 = values[b0 + c0];
	let p1 = values[b0 + c1];
	let p2 = values[b0 + c2];
	let p3 = values[b0 + c3];
	if (!isFinite(p0) || !isFinite(p1) || !isFinite(p2) || !isFinite(p3))
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	const r0 = wx0 * p0 + wx1 * p1 + wx2 * p2 + wx3 * p3;

	const b1 = y * nx;
	p0 = values[b1 + c0];
	p1 = values[b1 + c1];
	p2 = values[b1 + c2];
	p3 = values[b1 + c3];
	if (!isFinite(p0) || !isFinite(p1) || !isFinite(p2) || !isFinite(p3))
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	const r1 = wx0 * p0 + wx1 * p1 + wx2 * p2 + wx3 * p3;
	let lo = Math.min(p1, p2);
	let hi = Math.max(p1, p2);

	const b2 = (y + 1) * nx;
	p0 = values[b2 + c0];
	p1 = values[b2 + c1];
	p2 = values[b2 + c2];
	p3 = values[b2 + c3];
	if (!isFinite(p0) || !isFinite(p1) || !isFinite(p2) || !isFinite(p3))
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	const r2 = wx0 * p0 + wx1 * p1 + wx2 * p2 + wx3 * p3;
	lo = Math.min(lo, p1, p2);
	hi = Math.max(hi, p1, p2);

	const b3 = (y + 2) * nx;
	p0 = values[b3 + c0];
	p1 = values[b3 + c1];
	p2 = values[b3 + c2];
	p3 = values[b3 + c3];
	if (!isFinite(p0) || !isFinite(p1) || !isFinite(p2) || !isFinite(p3))
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	const r3 = wx0 * p0 + wx1 * p1 + wx2 * p2 + wx3 * p3;

	// Interpolate the 4 row-results in Y, then clamp to the cell range
	const ty2 = yFraction * yFraction;
	const ty3 = ty2 * yFraction;
	const result =
		0.5 * (-ty3 + 2 * ty2 - yFraction) * r0 +
		0.5 * (3 * ty3 - 5 * ty2 + 2) * r1 +
		0.5 * (-3 * ty3 + 4 * ty2 + yFraction) * r2 +
		0.5 * (ty3 - ty2) * r3;
	return roundWithPrecision(Math.min(Math.max(result, lo), hi));
};

// 1D Catmull-Rom (tension-0 cardinal spline) over the middle interval [p1, p2]
// of a uniform 4-point stencil, evaluated at t ∈ [0,1]. Exported for grids that
// interpolate per-row before combining (e.g. the reduced-Gaussian grid).
export const catmullRom1D = (t: number, p0: number, p1: number, p2: number, p3: number): number => {
	const t2 = t * t;
	const t3 = t2 * t;
	return (
		0.5 * (-t3 + 2 * t2 - t) * p0 +
		0.5 * (3 * t3 - 5 * t2 + 2) * p1 +
		0.5 * (-3 * t3 + 4 * t2 + t) * p2 +
		0.5 * (t3 - t2) * p3
	);
};

// 1D monotone cubic Hermite (Fritsch–Carlson / PCHIP) over the middle interval
// [p1, p2] of a uniform 4-point stencil, evaluated at t ∈ [0,1]. The endpoint
// tangents are the harmonic mean of the neighbouring secant slopes and are
// zeroed at a local extremum (sign change or flat run). This makes the segment
// shape-preserving: the result stays within [min(p1,p2), max(p1,p2)] and cannot
// ring past a local extremum.
export const monotoneHermite = (
	t: number,
	p0: number,
	p1: number,
	p2: number,
	p3: number
): number => {
	const d0 = p1 - p0; // left secant
	const d1 = p2 - p1; // middle secant (the interval, h = 1)
	const d2 = p3 - p2; // right secant

	const m1 = d0 * d1 <= 0 ? 0 : (2 * d0 * d1) / (d0 + d1);
	const m2 = d1 * d2 <= 0 ? 0 : (2 * d1 * d2) / (d1 + d2);

	const t2 = t * t;
	const t3 = t2 * t;
	return (
		(2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2 + (t3 - t2) * m2
	);
};

// Separable monotone bicubic (Fritsch–Carlson / PCHIP) interpolation. Like the
// Catmull-Rom interpolateCubic it is C1-continuous and removes the bilinear
// "staircase" faceting, but because its slopes are limited it is shape-preserving:
// it never overshoots the surrounding samples, so it cannot produce the spurious
// extra colour bands / contour wiggles that ringing causes near a breakpoint —
// and it needs no hard min/max clamp to achieve that. The 4x4 stencil is
// unavailable at the grid border and cubic would smear values across masked (NaN)
// cells, so in those cases it falls back to NaN-aware bilinear, exactly like cubic.
export const interpolateMonotone = (
	values: Float32Array,
	x: number,
	y: number,
	xFraction: number,
	yFraction: number,
	nx: number,
	ny: number,
	longitudeWrap: boolean = false
): number => {
	// Rows y-1 .. y+2 must all exist
	if (y < 1 || y >= ny - 2) {
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	}

	// Column indices, wrapping in longitude for global grids
	let c0: number, c1: number, c2: number, c3: number;
	if (longitudeWrap) {
		c0 = (x - 1 + nx) % nx;
		c1 = x % nx;
		c2 = (x + 1) % nx;
		c3 = (x + 2) % nx;
	} else if (x < 1 || x >= nx - 2) {
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	} else {
		c0 = x - 1;
		c1 = x;
		c2 = x + 1;
		c3 = x + 2;
	}

	// Interpolate each of the 4 rows in X with the monotone spline. Any missing
	// sample -> fall back to NaN-aware bilinear. Unlike Catmull-Rom the X weights
	// depend on the row's own values (slope limiting), so they can't be shared.
	const b0 = (y - 1) * nx;
	let p0 = values[b0 + c0];
	let p1 = values[b0 + c1];
	let p2 = values[b0 + c2];
	let p3 = values[b0 + c3];
	if (!isFinite(p0) || !isFinite(p1) || !isFinite(p2) || !isFinite(p3))
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	const r0 = monotoneHermite(xFraction, p0, p1, p2, p3);

	const b1 = y * nx;
	p0 = values[b1 + c0];
	p1 = values[b1 + c1];
	p2 = values[b1 + c2];
	p3 = values[b1 + c3];
	if (!isFinite(p0) || !isFinite(p1) || !isFinite(p2) || !isFinite(p3))
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	const r1 = monotoneHermite(xFraction, p0, p1, p2, p3);

	const b2 = (y + 1) * nx;
	p0 = values[b2 + c0];
	p1 = values[b2 + c1];
	p2 = values[b2 + c2];
	p3 = values[b2 + c3];
	if (!isFinite(p0) || !isFinite(p1) || !isFinite(p2) || !isFinite(p3))
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	const r2 = monotoneHermite(xFraction, p0, p1, p2, p3);

	const b3 = (y + 2) * nx;
	p0 = values[b3 + c0];
	p1 = values[b3 + c1];
	p2 = values[b3 + c2];
	p3 = values[b3 + c3];
	if (!isFinite(p0) || !isFinite(p1) || !isFinite(p2) || !isFinite(p3))
		return interpolateLinear(values, x, y, xFraction, yFraction, nx, longitudeWrap);
	const r3 = monotoneHermite(xFraction, p0, p1, p2, p3);

	// Interpolate the 4 row-results in Y with the same monotone spline.
	return roundWithPrecision(monotoneHermite(yFraction, r0, r1, r2, r3));
};
