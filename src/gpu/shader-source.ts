/**
 * GLSL generator for the GPU render paths.
 *
 * A fragment shader is assembled per render configuration: one *sampling
 * function per layer* (seamless composites have several layers, plain domains
 * exactly one), specialised at compile time for the layer's grid kind
 * (regular / projected / reduced-gaussian) and the interpolation method. The
 * math is a direct port of the CPU implementations so both paths produce the
 * same picture:
 *
 * - grid lookup:      grids/regular.ts locate(), grids/projected.ts
 *                     findPointInterpolated(), grids/gaussian.ts
 * - projections:      grids/projections.ts (forward transforms only)
 * - interpolation:    grids/interpolations.ts (NaN-aware trapezoid bilinear,
 *                     Catmull-Rom with overshoot clamp, monotone Hermite)
 * - colour mapping:   utils/styling.ts, baked into a 1D LUT texture (color-lut.ts)
 *
 * Missing data (NaN in the Float32Array) is encoded as a large sentinel value
 * at texture upload time: NaN behaviour in GPU float textures is not reliable
 * across drivers, a `> 1e36` comparison is.
 */
import { projectPointSource } from './terrain-elevation';

import type { InterpolationMethod } from '../types';

/** Values >= this threshold in the data texture mean "missing" (CPU-side NaN). */
export const MISSING_SENTINEL = 3.0e38;

export interface LayerShaderSpec {
	/**
	 * 'latband' (a native ICON grid) is not looked up per pixel but drawn as a
	 * mesh of its cell centres (latbandVertexSource); single layer only.
	 */
	gridKind: 'regular' | 'projected' | 'gaussian' | 'latband';
	projectionName?:
		| 'StereographicProjection'
		| 'RotatedLatLonProjection'
		| 'LambertConformalConicProjection'
		| 'LambertAzimuthalEqualAreaProjection';
}

export interface FragmentShaderSpec {
	/** Finest-first, at least one. A plain (non-seamless) domain is one layer. */
	layers: LayerShaderSpec[];
	interpolation: InterpolationMethod;
	/**
	 * Multi-layer temporal blend: every layer carries a previous-timestep
	 * texture and the composite of both timesteps is mixed by u_mix. Single
	 * layers always compile the temporal path.
	 */
	temporal?: boolean;
	/**
	 * Isolines of the contour lattice (contour-field.ts), a smoothed copy of
	 * the (temporally blended) value field: antialiased lines at every multiple
	 * of a step, or at explicit levels. They morph with the value blend, follow
	 * the globe and have no tile seams; labels stay on the CPU contour pipeline.
	 */
	contours?: boolean;
	/**
	 * Write the composite value (and that there is one) instead of its colour:
	 * the pass the contour lattice is sampled from (contour-field.ts).
	 */
	field?: boolean;
	/**
	 * Polygon clipping: an alpha mask texture rasterised from the clip polygons
	 * in mercator space (see clip-mask.ts), multiplied into the output. The
	 * rectangular u_clipBounds clip stays independent of this.
	 */
	clipMask?: boolean;
	/**
	 * Wind-advected temporal blend (lattice layers with previous textures):
	 * instead of mixing the two timesteps in place, the previous field is read
	 * upwind and the next one downwind of where the wind carries the air
	 * between them, so rain and cloud drift with the flow through the blend.
	 * Every layer brings its wind, on a grid of the same kind. A native ICON
	 * mesh, which has no field to read away from its own points, adds the drift
	 * to its blend in place from a lattice of its grid.
	 */
	advect?: boolean;
}

export const shaderKey = (spec: FragmentShaderSpec): string =>
	spec.layers.map((l) => `${l.gridKind}:${l.projectionName ?? ''}`).join('|') +
	`|${spec.interpolation}${spec.temporal ? '|t' : ''}${spec.contours ? '|ct' : ''}${spec.field ? '|fd' : ''}${spec.clipMask ? '|cm' : ''}${spec.advect ? '|adv' : ''}`;

/**
 * MapLibre's per-projection shader chunk for custom layers
 * (CustomRenderMethodInput['shaderData']): a vertex prelude declaring
 * `projectTile(vec2 mercator01)` plus the matching defines. Compiled shaders
 * are cached per `variantName` (it changes whenever the prelude does).
 */
export interface ProjectionShaderData {
	variantName: string;
	vertexShaderPrelude: string;
	define: string;
}

const VERTEX_BODY = `
in vec2 a_uv;

// Quad corners in mercator [0..1] space: (x0, y0) top-left, (x1, y1) bottom-right.
uniform vec4 u_quad;

out vec2 v_mercator;

void main() {
	vec2 pos = mix(u_quad.xy, u_quad.zw, a_uv);
	v_mercator = pos;
	// Whole-world offset for antimeridian copies (-1, 0, +1 worlds).
	gl_Position = projectPoint(vec2(pos.x + u_worldOffset, pos.y));
}
`;

/**
 * Vertex shader over the composite's mercator rectangle. The varying carries
 * mercator coordinates of the base world copy (world wrapping only offsets the
 * clip-space position), so the fragment shader always sees continuous
 * longitudes.
 *
 * Positions go through the map's own `projectTile` from MapLibre's shaderData
 * (mercator, globe and the transition between them); the geometry must
 * therefore be a subdivided mesh so it can curve around the sphere. `elevated`
 * lifts the mesh onto the terrain (see terrain-elevation.ts).
 */
export const vertexSource = (shaderData: ProjectionShaderData, elevated = false): string =>
	`#version 300 es
${shaderData.vertexShaderPrelude}
${shaderData.define}
${projectPointSource(elevated)}
${VERTEX_BODY}`;

// A native ICON grid's mesh (latband-mesh.ts), drawn without attributes in
// ranges of polygons, each a fan of triangles around its centre: vertex
// gl_VertexID is corner (gl_VertexID % 3) of the fan triangle
// (gl_VertexID % 18) / 3 of polygon u_polygonOffset + gl_VertexID / 18, the
// centre first, then two neighbouring cells of the ring. What a triangle
// carries to its fragments (flat) is computed on its last corner only, the
// one flat shading takes it from: the values of the centre (the mean of the
// ring) and of the two cells, and for the smooth methods the cubic patch over
// them (LatBandGrid.rasterise does the same on the CPU).
const latbandVertexBody = (smooth: boolean): string => `
precision highp int;
// Samplers default to lowp in the vertex stage too: positions and values
// read through them would lose their precision and the missing-value marker.
precision highp sampler2D;
precision highp usampler2D;
// The cells of every polygon's ring, six per polygon and four to a texel,
// 0xffffffff past a ring's last.
uniform usampler2D u_meshPolygons;
// Mercator x and y: per polygon of its centre, per cell of the cell's.
uniform sampler2D u_meshCentres;
uniform sampler2D u_meshPoints;${
	smooth
		? `
// The up to three cells next to every cell, three per cell and four to a
// texel, 0xffffffff past the last.
uniform usampler2D u_meshNeighbours;
// 0 while cells are too small on screen for a smooth patch to show: linear.
uniform float u_meshSmooth;`
		: ''
}
// Texels per row of the mesh textures.
uniform int u_meshWidth;
uniform int u_polygonOffset;
// Cell values in model order, rows of u_valuesWidth texels: the current and
// the previous timestep (same cells, so the temporal blend needs no lookup).
uniform sampler2D u_values0;
uniform sampler2D u_valuesPrev;
uniform int u_valuesWidth;
uniform float u_mix;

out vec2 v_mercator;
// Weights of the centre and the two cells.
out vec3 v_bary;
// Positions of the two cells, for the nearest one.
flat out vec4 v_corners;
// Values of the centre and the two cells.
flat out vec3 v_fan;
flat out vec3 v_fanPrev;${
	smooth
		? `
// The cubic patch: the control points along the edges leaving the centre
// (to a, to b) and cell a (to the centre, to b), then those leaving cell b
// and the middle one, and the range of the ring's values it is held within
// (low above high: no patch, linear).
flat out vec4 v_patchA;
flat out vec3 v_patchB;
flat out vec2 v_range;
flat out vec4 v_patchAPrev;
flat out vec3 v_patchBPrev;
flat out vec2 v_rangePrev;`
		: ''
}

const uint NO_CELL = 0xffffffffu;
const float NO_VALUE = 3.0e38;

ivec2 texelOf(int i, int width) {
	return ivec2(i % width, i / width);
}

// The copy of a cell's position nearest mercator x: a polygon across the
// antimeridian stays whole.
vec2 pointNear(uint cell, float x) {
	vec2 p = texelFetch(u_meshPoints, texelOf(int(cell), u_meshWidth), 0).xy;
	return vec2(p.x - floor(p.x - x + 0.5), p.y);
}

float valueOf(sampler2D tex, uint cell) {
	return texelFetch(tex, texelOf(int(cell), u_valuesWidth), 0).r;
}

bool noValue(float v) {
	return !(abs(v) < 1.0e36);
}
${
	smooth
		? `
// The slope of the field at a cell, per unit of mercator: that of the plane
// through its three neighbours (through the cell and two of them where one
// is missing), shortened until it stays within the neighbours' values halfway
// to each of them.
vec2 slopeAt(sampler2D tex, uint cell, vec2 p0, float v0) {
	int first = 3 * int(cell);
	uvec4 q0 = texelFetch(u_meshNeighbours, texelOf(first >> 2, u_meshWidth), 0);
	uvec4 q1 = texelFetch(u_meshNeighbours, texelOf((first >> 2) + 1, u_meshWidth), 0);
	int at = first & 3;
	uvec3 others = at == 0 ? q0.xyz : (at == 1 ? q0.yzw : (at == 2 ? uvec3(q0.zw, q1.x) : uvec3(q0.w, q1.xy)));
	vec2 ps[3];
	float vs[3];
	int n = 0;
	for (int j = 0; j < 3; j++) {
		uint other = others[j];
		if (other == NO_CELL) break;
		float value = valueOf(tex, other);
		if (noValue(value)) continue;
		ps[n] = pointNear(other, p0.x);
		vs[n] = value;
		n++;
	}
	if (n < 2) return vec2(0.0);
	if (n == 2) {
		ps[2] = p0;
		vs[2] = v0;
	}
	vec2 u = ps[1] - ps[0];
	vec2 w = ps[2] - ps[0];
	float det = u.x * w.y - u.y * w.x;
	if (det == 0.0) return vec2(0.0);
	vec2 g = vec2(
		(vs[1] - vs[0]) * w.y - (vs[2] - vs[0]) * u.y,
		(vs[2] - vs[0]) * u.x - (vs[1] - vs[0]) * w.x
	) / det;
	float low = min(min(v0, vs[0]), min(vs[1], vs[2]));
	float high = max(max(v0, vs[0]), max(vs[1], vs[2]));
	float keep = 1.0;
	for (int j = 0; j < n; j++) {
		float rise = dot(g, ps[j] - p0) / 2.0;
		if (rise > 0.0) keep = min(keep, (high - v0) / rise);
		else if (rise < 0.0) keep = min(keep, (low - v0) / rise);
	}
	return g * keep;
}
`
		: ''
}
// What fan triangle 'sector' of a polygon carries, for one timestep.
void fanOf(
	sampler2D tex, uint ring[6], int count, int sector, vec2 c,
	out vec3 fan${smooth ? ', out vec4 patchA, out vec3 patchB, out vec2 range' : ''}
) {
	float vs[6];
	float sum = 0.0;
	float valued = 0.0;
	float low = NO_VALUE;
	float high = -NO_VALUE;
	for (int i = 0; i < count; i++) {
		vs[i] = valueOf(tex, ring[i]);
		if (noValue(vs[i])) continue;
		sum += vs[i];
		valued += 1.0;
		low = min(low, vs[i]);
		high = max(high, vs[i]);
	}
	int next = sector + 1 == count ? 0 : sector + 1;
	// the centre carries the mean of the cells with a value
	float vc = valued >= 2.0 ? sum / valued : NO_VALUE;
	float va = vs[sector];
	float vb = vs[next];
	fan = vec3(vc, va, vb);${
		smooth
			? `
	patchA = vec4(0.0);
	patchB = vec3(0.0);
	range = vec2(1.0, 0.0);
	if (u_meshSmooth < 0.5 || noValue(vc) || noValue(va) || noValue(vb)) return;
	vec2 ps[6];
	for (int i = 0; i < count; i++) ps[i] = pointNear(ring[i], c.x);
	// the centre's slope: the area-weighted mean of the fan's linear triangles
	vec2 gc = vec2(0.0);
	float area = 0.0;
	for (int k = 0; k < count; k++) {
		int n = k + 1 == count ? 0 : k + 1;
		if (noValue(vs[k]) || noValue(vs[n])) continue;
		vec2 u = ps[k] - c;
		vec2 w = ps[n] - c;
		float det = u.x * w.y - u.y * w.x;
		if (det == 0.0) continue;
		gc += sign(det) * vec2(
			(vs[k] - vc) * w.y - (vs[n] - vc) * u.y,
			(vs[n] - vc) * u.x - (vs[k] - vc) * w.x
		);
		area += abs(det);
	}
	if (area > 0.0) gc /= area;
	vec2 a = ps[sector];
	vec2 b = ps[next];
	vec2 ga = slopeAt(tex, ring[sector], a, va);
	vec2 gb = slopeAt(tex, ring[next], b, vb);
	// Bezier control points: a corner's value plus a third of its slope along
	// each edge leaving it, and a middle point that keeps a quadratic exact
	float c01 = vc + dot(gc, a - c) / 3.0;
	float c02 = vc + dot(gc, b - c) / 3.0;
	float c10 = va + dot(ga, c - a) / 3.0;
	float c12 = va + dot(ga, b - a) / 3.0;
	float c20 = vb + dot(gb, c - b) / 3.0;
	float c21 = vb + dot(gb, a - b) / 3.0;
	patchA = vec4(c01, c02, c10, c12);
	patchB = vec3(c20, c21, (c01 + c02 + c10 + c12 + c20 + c21) / 4.0 - (vc + va + vb) / 6.0);
	range = vec2(low, high);`
			: ''
	}
}

void main() {
	int polygon = u_polygonOffset + gl_VertexID / 18;
	int sector = (gl_VertexID % 18) / 3;
	int corner = gl_VertexID % 3;
	// six cells from two texels of four: they start at the first or the third
	int first = 6 * polygon;
	uvec4 q0 = texelFetch(u_meshPolygons, texelOf(first >> 2, u_meshWidth), 0);
	uvec4 q1 = texelFetch(u_meshPolygons, texelOf((first >> 2) + 1, u_meshWidth), 0);
	uint ring[6];
	if ((first & 2) == 0) ring = uint[6](q0.x, q0.y, q0.z, q0.w, q1.x, q1.y);
	else ring = uint[6](q0.z, q0.w, q1.x, q1.y, q1.z, q1.w);
	int count = 6;
	while (count > 0 && ring[count - 1] == NO_CELL) count--;

	v_mercator = vec2(0.0);
	v_bary = vec3(0.0);
	v_corners = vec4(0.0);
	v_fan = vec3(NO_VALUE);
	v_fanPrev = vec3(NO_VALUE);${
		smooth
			? `
	v_patchA = vec4(0.0);
	v_patchB = vec3(0.0);
	v_range = vec2(1.0, 0.0);
	v_patchAPrev = vec4(0.0);
	v_patchBPrev = vec3(0.0);
	v_rangePrev = vec2(1.0, 0.0);`
			: ''
	}
	// a polygon of fewer cells has fewer fan triangles: the rest collapse
	if (sector >= count) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	int next = sector + 1 == count ? 0 : sector + 1;
	vec2 c = texelFetch(u_meshCentres, texelOf(polygon, u_meshWidth), 0).xy;
	vec2 a = pointNear(ring[sector], c.x);
	vec2 b = pointNear(ring[next], c.x);
	v_bary = vec3(corner == 0 ? 1.0 : 0.0, corner == 1 ? 1.0 : 0.0, corner == 2 ? 1.0 : 0.0);
	vec2 pos = corner == 0 ? c : (corner == 1 ? a : b);
	v_mercator = pos;
	// Over terrain the corners sit on the drawn surface (the depth pre-pass),
	// depth-tested against it like the arrows; flat maps just project.
	gl_Position = projectSurfacePoint(vec2(pos.x + u_worldOffset, pos.y));
	if (corner != 2) return;

	v_corners = vec4(a, b);
	vec3 fan;${
		smooth
			? `
	vec4 patchA;
	vec3 patchB;
	vec2 range;
	fanOf(u_values0, ring, count, sector, c, fan, patchA, patchB, range);
	v_fan = fan;
	v_patchA = patchA;
	v_patchB = patchB;
	v_range = range;
	if (u_mix < 1.0) fanOf(u_valuesPrev, ring, count, sector, c, fan, patchA, patchB, range);
	v_fanPrev = fan;
	v_patchAPrev = patchA;
	v_patchBPrev = patchB;
	v_rangePrev = range;`
			: `
	fanOf(u_values0, ring, count, sector, c, fan);
	v_fan = fan;
	if (u_mix < 1.0) fanOf(u_valuesPrev, ring, count, sector, c, fan);
	v_fanPrev = fan;`
	}
}
`;

/** Whether a method draws the cubic patch (see latbandVertexBody). */
export const latbandSmooth = (interpolation: InterpolationMethod): boolean =>
	interpolation !== 'nearest' && interpolation !== 'linear';

/** Vertex shader of a native ICON grid's mesh (see latbandVertexBody). */
export const latbandVertexSource = (
	shaderData: ProjectionShaderData,
	elevated = false,
	smooth = false
): string =>
	`#version 300 es
${shaderData.vertexShaderPrelude}
${shaderData.define}
${projectPointSource(elevated)}
${latbandVertexBody(smooth)}`;

/** The arguments of latbandValue for the current or the previous timestep. */
const latbandArguments = (interpolation: InterpolationMethod, suffix: string): string =>
	`v_fan${suffix}` +
	(latbandSmooth(interpolation) ? `, v_patchA${suffix}, v_patchB${suffix}, v_range${suffix}` : '');

/**
 * The fragment side of a native ICON grid's mesh: the value at the fragment
 * with the CPU tile path's rules (LatBandGrid). 'nearest' is the closer of
 * the fan triangle's two cells: a polygon's cells lie on one circle around
 * its centre, so between two of them no other cell is nearer. 'linear'
 * interpolates between the centre and the two cells, the other methods along
 * the cubic patch held within the ring's values, and all fall back to the
 * nearer cell where a value is missing. Every point of a polygon lies within
 * the acceptance radius of a cell (see triangulation.ts), so no distance
 * check is needed.
 */
const latbandValueSource = (interpolation: InterpolationMethod): string => `
in vec3 v_bary;
flat in vec4 v_corners;
flat in vec3 v_fan;
flat in vec3 v_fanPrev;${
	latbandSmooth(interpolation)
		? `
flat in vec4 v_patchA;
flat in vec3 v_patchB;
flat in vec2 v_range;
flat in vec4 v_patchAPrev;
flat in vec3 v_patchBPrev;
flat in vec2 v_rangePrev;`
		: ''
}

float latbandValue(vec3 fan${latbandSmooth(interpolation) ? ', vec4 patchA, vec3 patchB, vec2 range' : ''}) {
	vec2 da = v_mercator - v_corners.xy;
	vec2 db = v_mercator - v_corners.zw;
	float nearest = dot(da, da) <= dot(db, db) ? fan.y : fan.z;${
		interpolation === 'nearest'
			? ''
			: `
	if (isMissing(fan.x) || isMissing(fan.y) || isMissing(fan.z)) return nearest;${
		latbandSmooth(interpolation)
			? `
	if (range.x <= range.y) {
		vec3 l = v_bary;
		vec3 l2 = l * l;
		float value = dot(fan, l2 * l)
			+ 3.0 * (patchA.x * l2.x * l.y + patchA.y * l2.x * l.z
				+ patchA.z * l2.y * l.x + patchA.w * l2.y * l.z
				+ patchB.x * l2.z * l.x + patchB.y * l2.z * l.y)
			+ 6.0 * patchB.z * l.x * l.y * l.z;
		return clamp(value, range.x, range.y);
	}`
			: ''
	}
	return dot(v_bary, fan);`
	}
	return nearest;
}
`;

// ─── Shared building blocks ──────────────────────────────────────────────────

const COMMON = `
const float PI = 3.141592653589793;
const float MISSING = 3.0e38;
const float MISSING_THRESHOLD = 1.0e36;

// (sin, cos) of an angle in radians, from a polynomial instead of the
// built-ins. GLSL leaves the accuracy of sin/cos/tan to the driver (Vulkan
// only asks for 2^-11) and software renderers use that slack: SwiftShader is
// off by 2e-4. A projection scales the result by the earth radius, so with
// the built-ins a 2 km Lambert grid sits half a cell away from the CPU path
// there. The polynomial stays within 4e-7 on any driver.
vec2 sinCos(float x) {
	// Quarter turns q, remainder r in [-pi/4, pi/4].
	float q = floor(x * (2.0 / PI) + 0.5);
	float r = x - q * (0.5 * PI);
	float r2 = r * r;
	float s = r * (1.0 + r2 * (-1.0 / 6.0 + r2 * (1.0 / 120.0 + r2 * (-1.0 / 5040.0 + r2 / 362880.0))));
	float c = 1.0 + r2 * (-0.5 + r2 * (1.0 / 24.0 + r2 * (-1.0 / 720.0 + r2 * (1.0 / 40320.0 - r2 / 3628800.0))));
	float quadrant = q - 4.0 * floor(q * 0.25);
	if (quadrant < 0.5) return vec2(s, c);
	if (quadrant < 1.5) return vec2(c, -s);
	if (quadrant < 2.5) return vec2(-s, -c);
	return vec2(-c, s);
}

bool isMissing(float v) {
	// Catches the sentinel, infinities and (on drivers that preserve them) NaNs:
	// a NaN comparison is false, so "!(< threshold)" is true for NaN.
	return !(abs(v) < MISSING_THRESHOLD);
}

// Set while the advected blend reads a field away from the pixel it draws: a
// sample the wind carries past the edge of a grid is then read at that edge.
// Left missing, it would send the pixel back to the blend in place for as
// long as the sample is outside, and a band along the border of a regional
// model would jump between the two all through the blend. Only the coarsest
// grid of a composite is read this way: past a finer one the field goes on in
// the coarser, which the values at the finer edge would cover everywhere.
bool g_stayOnGrid = false;

// Rectangular-grid metadata shared by the interpolators (regular + projected).
struct GridMeta {
	ivec2 n;
	bool lonWrap;
	// Row width of a value texture packed row-major (grid wider or taller than
	// MAX_TEXTURE_SIZE, see valueTextureLayout); 0 = one texel row per grid row.
	int pack;
};

float readValue(sampler2D tex, GridMeta m, int x, int y) {
	if (m.pack > 0) {
		int i = y * m.n.x + x;
		return texelFetch(tex, ivec2(i % m.pack, i / m.pack), 0).r;
	}
	return texelFetch(tex, ivec2(x, y), 0).r;
}

// Web-mercator y in [0..1] -> latitude in degrees (utils/math.ts tile2lat at z=0).
float mercToLat(float y) {
	float n = PI - 2.0 * PI * y;
	return degrees(atan(0.5 * (exp(n) - exp(-n))));
}

struct Cell {
	int x;
	int y;
	float xf;
	float yf;
	bool ok;
};
`;

// NaN-aware bilinear over a possibly-trapezoidal cell — full port of
// interpolations.ts bilinearNaNAware (rectangular grids call it with
// xfLower == xfUpper, collapsing the trapezoid conditions).
const BILINEAR_NAN_AWARE = `
float bilinearNaNAware(float p0, float p1, float p2, float p3, float xfL, float xfU, float yf) {
	float w0 = (1.0 - xfL) * (1.0 - yf);
	float w1 = xfL * (1.0 - yf);
	float w2 = (1.0 - xfU) * yf;
	float w3 = xfU * yf;

	bool n0 = isMissing(p0);
	bool n1 = isMissing(p1);
	bool n2 = isMissing(p2);
	bool n3 = isMissing(p3);

	if (!n0 && !n1 && !n2 && !n3) {
		return p0 * w0 + p1 * w1 + p2 * w2 + p3 * w3;
	}

	// Effective horizontal fraction at the sample's latitude.
	float xf = (1.0 - yf) * xfL + yf * xfU;

	if (n0 && !n1 && !n2 && !n3) {
		if (xfL < xfU || xf + yf < 1.0) return MISSING;
		return (p1 * w1 + p2 * w2 + p3 * w3) / (w1 + w2 + w3);
	}
	if (!n0 && n1 && !n2 && !n3) {
		if (xfL > xfU || xf - yf > 0.0) return MISSING;
		return (p0 * w0 + p2 * w2 + p3 * w3) / (w0 + w2 + w3);
	}
	if (!n0 && !n1 && n2 && !n3) {
		if (xfL > xfU || yf - xf > 0.0) return MISSING;
		return (p0 * w0 + p1 * w1 + p3 * w3) / (w0 + w1 + w3);
	}
	if (!n0 && !n1 && !n2 && n3) {
		if (xfL < xfU || xf + yf > 1.0) return MISSING;
		return (p0 * w0 + p1 * w1 + p2 * w2) / (w0 + w1 + w2);
	}

	return MISSING;
}
`;

const SPLINES = `
float catmullRom1D(float t, float p0, float p1, float p2, float p3) {
	float t2 = t * t;
	float t3 = t2 * t;
	return 0.5 * (-t3 + 2.0 * t2 - t) * p0 +
		0.5 * (3.0 * t3 - 5.0 * t2 + 2.0) * p1 +
		0.5 * (-3.0 * t3 + 4.0 * t2 + t) * p2 +
		0.5 * (t3 - t2) * p3;
}

float monotoneHermite(float t, float p0, float p1, float p2, float p3) {
	float d0 = p1 - p0;
	float d1 = p2 - p1;
	float d2 = p3 - p2;

	float m1 = d0 * d1 <= 0.0 ? 0.0 : (2.0 * d0 * d1) / (d0 + d1);
	float m2 = d1 * d2 <= 0.0 ? 0.0 : (2.0 * d1 * d2) / (d1 + d2);

	float t2 = t * t;
	float t3 = t2 * t;
	return (2.0 * t3 - 3.0 * t2 + 1.0) * p1 + (t3 - 2.0 * t2 + t) * m1 +
		(-2.0 * t3 + 3.0 * t2) * p2 + (t3 - t2) * m2;
}
`;

/**
 * What a linear sampler reads at a grid point and how it blends the four: a
 * scalar, or the east/north components of a magnitude + direction pair. One
 * template writes both flavours, so the vector samplers of the particle pass
 * cannot drift from the scalar ones the raster draws with.
 */
interface LinearFlavour {
	type: 'float' | 'vec2';
	suffix: '' | 'Vector';
	samplers: string;
	missing: string;
	blend: string;
	rectRead: (x: string, y: string) => string;
	gaussRead: (index: string) => string;
}

const SCALAR_LINEAR: LinearFlavour = {
	type: 'float',
	suffix: '',
	samplers: 'sampler2D tex',
	missing: 'MISSING',
	blend: 'bilinearNaNAware',
	rectRead: (x, y) => `readValue(tex, m, ${x}, ${y})`,
	gaussRead: (index) => `gaussRead(tex, g, ${index})`
};

const VECTOR_LINEAR: LinearFlavour = {
	type: 'vec2',
	suffix: 'Vector',
	samplers: 'sampler2D magnitude, sampler2D direction',
	missing: 'vec2(MISSING)',
	blend: 'bilinearVector',
	rectRead: (x, y) =>
		`componentsOf(readValue(magnitude, m, ${x}, ${y}), readValue(direction, m, ${x}, ${y}))`,
	gaussRead: (index) =>
		`componentsOf(gaussRead(magnitude, g, ${index}), gaussRead(direction, g, ${index}))`
};

// The protocol stores every vector field as magnitude + direction, and an
// angle cannot be interpolated across 0/360, so each grid point is turned
// into its components before the four are blended.
const VECTOR_HELPERS = `
// East/north components from a magnitude and the direction the flow comes
// from, in degrees: the flow bearing is that direction turned by 180.
vec2 componentsOf(float magnitude, float direction) {
	if (isMissing(magnitude) || isMissing(direction)) return vec2(MISSING);
	float bearing = radians(direction + 180.0);
	return magnitude * vec2(sin(bearing), cos(bearing));
}

vec2 bilinearVector(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float xfL, float xfU, float yf) {
	return vec2(
		bilinearNaNAware(p0.x, p1.x, p2.x, p3.x, xfL, xfU, yf),
		bilinearNaNAware(p0.y, p1.y, p2.y, p3.y, xfL, xfU, yf)
	);
}
`;

const rectLinear = (f: LinearFlavour): string => `
${f.type} interpLinear${f.suffix}(${f.samplers}, GridMeta m, Cell c) {
	int x1;
	if (m.lonWrap) {
		x1 = (c.x + 1) % m.n.x;
	} else {
		x1 = c.x + 1;
		if (x1 >= m.n.x) return ${f.missing}; // right border
	}
	if (c.y + 1 >= m.n.y) return ${f.missing}; // bottom border

	${f.type} p0 = ${f.rectRead('c.x', 'c.y')};
	${f.type} p1 = ${f.rectRead('x1', 'c.y')};
	${f.type} p2 = ${f.rectRead('c.x', 'c.y + 1')};
	${f.type} p3 = ${f.rectRead('x1', 'c.y + 1')};
	return ${f.blend}(p0, p1, p2, p3, c.xf, c.xf, c.yf);
}
`;

// Interpolators over a rectangular (regular/projected) grid.
const RECT_INTERPOLATORS = `${rectLinear(SCALAR_LINEAR)}
float interpNearest(sampler2D tex, GridMeta m, Cell c) {
	int xi = c.xf >= 0.5 ? c.x + 1 : c.x;
	int yi = c.yf >= 0.5 ? min(c.y + 1, m.n.y - 1) : c.y;
	if (xi >= m.n.x) {
		xi = m.lonWrap ? xi % m.n.x : m.n.x - 1;
	}
	return readValue(tex, m, xi, yi);
}

// Returns false when the 4x4 stencil is unavailable and the caller must fall
// back to bilinear. Fills the four wrapped/clamped column indices.
bool stencilColumns(GridMeta m, Cell c, out int c0, out int c1, out int c2, out int c3) {
	c0 = 0; c1 = 0; c2 = 0; c3 = 0;
	if (c.y < 1 || c.y >= m.n.y - 2) return false;
	if (m.lonWrap) {
		c0 = (c.x - 1 + m.n.x) % m.n.x;
		c1 = c.x % m.n.x;
		c2 = (c.x + 1) % m.n.x;
		c3 = (c.x + 2) % m.n.x;
		return true;
	}
	if (c.x < 1 || c.x >= m.n.x - 2) return false;
	c0 = c.x - 1;
	c1 = c.x;
	c2 = c.x + 1;
	c3 = c.x + 2;
	return true;
}

float interpCubic(sampler2D tex, GridMeta m, Cell c) {
	int c0, c1, c2, c3;
	if (!stencilColumns(m, c, c0, c1, c2, c3)) return interpLinear(tex, m, c);

	// Catmull-Rom basis weights for the shared x fraction.
	float tx2 = c.xf * c.xf;
	float tx3 = tx2 * c.xf;
	float wx0 = 0.5 * (-tx3 + 2.0 * tx2 - c.xf);
	float wx1 = 0.5 * (3.0 * tx3 - 5.0 * tx2 + 2.0);
	float wx2 = 0.5 * (-3.0 * tx3 + 4.0 * tx2 + c.xf);
	float wx3 = 0.5 * (tx3 - tx2);

	float rows[4];
	float lo = 0.0;
	float hi = 0.0;
	for (int r = 0; r < 4; r++) {
		int yr = c.y - 1 + r;
		float p0 = readValue(tex, m, c0, yr);
		float p1 = readValue(tex, m, c1, yr);
		float p2 = readValue(tex, m, c2, yr);
		float p3 = readValue(tex, m, c3, yr);
		if (isMissing(p0) || isMissing(p1) || isMissing(p2) || isMissing(p3)) {
			return interpLinear(tex, m, c);
		}
		rows[r] = wx0 * p0 + wx1 * p1 + wx2 * p2 + wx3 * p3;
		// Track the inner 2x2 cell range (rows y and y+1, columns c1/c2) to clamp
		// Catmull-Rom overshoot, exactly like the CPU version.
		if (r == 1) {
			lo = min(p1, p2);
			hi = max(p1, p2);
		} else if (r == 2) {
			lo = min(lo, min(p1, p2));
			hi = max(hi, max(p1, p2));
		}
	}

	float result = catmullRom1D(c.yf, rows[0], rows[1], rows[2], rows[3]);
	return clamp(result, lo, hi);
}

float interpMonotone(sampler2D tex, GridMeta m, Cell c) {
	int c0, c1, c2, c3;
	if (!stencilColumns(m, c, c0, c1, c2, c3)) return interpLinear(tex, m, c);

	float rows[4];
	for (int r = 0; r < 4; r++) {
		int yr = c.y - 1 + r;
		float p0 = readValue(tex, m, c0, yr);
		float p1 = readValue(tex, m, c1, yr);
		float p2 = readValue(tex, m, c2, yr);
		float p3 = readValue(tex, m, c3, yr);
		if (isMissing(p0) || isMissing(p1) || isMissing(p2) || isMissing(p3)) {
			return interpLinear(tex, m, c);
		}
		rows[r] = monotoneHermite(c.xf, p0, p1, p2, p3);
	}
	return monotoneHermite(c.yf, rows[0], rows[1], rows[2], rows[3]);
}
`;

// Reduced-gaussian grid helpers (port of grids/gaussian.ts). The flat value
// array is packed row-major into a 2D texture; g = (latitudeLines, nxStart,
// texWidth, texelCount).
const GAUSSIAN_HELPERS = `
int gaussNxOf(int y, int L) {
	return y < L ? 20 + y * 4 : (2 * L - y - 1) * 4 + 20;
}

int gaussIntegral(int y, int L, int nxStart) {
	int count = 4 * L * (L + 9);
	return y < L
		? 2 * y * y + 18 * y - nxStart
		: count - (2 * (2 * L - y) * (2 * L - y) + 18 * (2 * L - y)) - nxStart;
}

float gaussRead(sampler2D tex, ivec4 g, int idx) {
	if (idx < 0 || idx >= g.w) return MISSING;
	return texelFetch(tex, ivec2(idx % g.z, idx / g.z), 0).r;
}

// Floored modulo without the % operator: GLSL ES leaves % undefined for
// negative operands, and some drivers return garbage for them (western
// hemisphere turned into per-row streaks on reduced-gaussian grids). The
// float round-trip is exact for the index magnitudes used here (< 2^24).
int modInt(int a, int b) {
	return a - b * int(floor(float(a) / float(b)));
}
`;

const gaussLinear = (f: LinearFlavour): string => `
${f.type} gaussSampleLinear${f.suffix}(${f.samplers}, ivec4 g, float lat, float lon) {
	int L = g.x;
	int rows = 2 * L;
	float dy = 180.0 / (float(rows) + 0.5);
	float yReal = float(L) - 1.0 - (lat - dy * 0.5) / dy;
	int yLower = modInt(int(floor(yReal)), rows);
	float yf = mod(yReal, 1.0);
	int yUpper = yLower + 1;

	int nxL = gaussNxOf(yLower, L);
	int nxU = gaussNxOf(yUpper, L);
	float dxL = 360.0 / float(nxL);
	float dxU = 360.0 / float(nxU);
	int xL0 = modInt(int(floor(lon / dxL)), nxL);
	int xU0 = modInt(int(floor(lon / dxU)), nxU);
	int iL = gaussIntegral(yLower, L, g.y);
	int iU = gaussIntegral(yUpper, L, g.y);
	float xfL = mod(lon / dxL, 1.0);
	float xfU = mod(lon / dxU, 1.0);

	${f.type} p0 = ${f.gaussRead('iL + xL0')};
	${f.type} p1 = ${f.gaussRead('iL + (xL0 + 1) % nxL')};
	${f.type} p2 = ${f.gaussRead('iU + xU0')};
	${f.type} p3 = ${f.gaussRead('iU + (xU0 + 1) % nxU')};
	// Rows differ in longitude points, so the cell is a trapezoid.
	return ${f.blend}(p0, p1, p2, p3, xfL, xfU, yf);
}
`;

const GAUSSIAN_SAMPLERS = `${gaussLinear(SCALAR_LINEAR)}
float gaussSampleNearest(sampler2D tex, ivec4 g, float lat, float lon) {
	int L = g.x;
	int rows = 2 * L;
	float dy = 180.0 / (float(rows) + 0.5);
	int y = modInt(int(floor(float(L) - 1.0 - (lat - dy * 0.5) / dy + 0.5)), rows);
	int nx = gaussNxOf(y, L);
	float dx = 360.0 / float(nx);
	int x = modInt(int(floor(lon / dx + 0.5)), nx);
	return gaussRead(tex, g, gaussIntegral(y, L, g.y) + x);
}

// Interpolate lon within one latitude row using a wrapping 4-point stencil.
// Returns MISSING if any stencil sample is missing; p0/p1 are the bracketing
// raw samples used by the caller's overshoot clamp.
float gaussRowInterp(sampler2D tex, ivec4 g, int y, float lon, bool monotone, out float p0, out float p1) {
	int nx = gaussNxOf(y, g.x);
	float dx = 360.0 / float(nx);
	int x0 = modInt(int(floor(lon / dx)), nx);
	float t = mod(lon / dx, 1.0);
	int base = gaussIntegral(y, g.x, g.y);

	float pm1 = gaussRead(tex, g, base + modInt(x0 - 1, nx));
	p0 = gaussRead(tex, g, base + x0);
	p1 = gaussRead(tex, g, base + (x0 + 1) % nx);
	float p2 = gaussRead(tex, g, base + (x0 + 2) % nx);

	if (isMissing(pm1) || isMissing(p0) || isMissing(p1) || isMissing(p2)) {
		return MISSING;
	}
	return monotone ? monotoneHermite(t, pm1, p0, p1, p2) : catmullRom1D(t, pm1, p0, p1, p2);
}

float gaussSampleCubic(sampler2D tex, ivec4 g, float lat, float lon, bool monotone) {
	int L = g.x;
	int rows = 2 * L;
	float dy = 180.0 / (float(rows) + 0.5);
	float yReal = float(L) - 1.0 - (lat - dy * 0.5) / dy;
	int yLower = int(floor(yReal));
	float yf = yReal - float(yLower);

	// 4-row latitude stencil unavailable near the poles -> bilinear fallback.
	if (yLower < 1 || yLower >= rows - 2) {
		return gaussSampleLinear(tex, g, lat, lon);
	}

	float a0, a1, b0, b1, c0, c1, d0, d1;
	float r0 = gaussRowInterp(tex, g, yLower - 1, lon, monotone, a0, a1);
	float r1 = gaussRowInterp(tex, g, yLower, lon, monotone, b0, b1);
	float r2 = gaussRowInterp(tex, g, yLower + 1, lon, monotone, c0, c1);
	float r3 = gaussRowInterp(tex, g, yLower + 2, lon, monotone, d0, d1);
	if (isMissing(r0) || isMissing(r1) || isMissing(r2) || isMissing(r3)) {
		return gaussSampleLinear(tex, g, lat, lon);
	}

	if (monotone) {
		return monotoneHermite(yf, r0, r1, r2, r3);
	}

	// Clamp Catmull-Rom overshoot to the bracketing samples of the inner cell.
	float result = catmullRom1D(yf, r0, r1, r2, r3);
	float lo = min(min(b0, b1), min(c0, c1));
	float hi = max(max(b0, b1), max(c0, c1));
	return clamp(result, lo, hi);
}
`;

// ─── Projections (forward only; constants precomputed in grid-uniforms.ts) ───

const PROJECTION_BODIES: Record<string, string> = {
	RotatedLatLonProjection: `
	// A = (cosTheta, sinTheta, cosPhi, sinPhi)
	vec2 scLon = sinCos(radians(lon));
	vec2 scLat = sinCos(radians(lat));
	float x1 = scLon.y * scLat.y;
	float y1 = scLon.x * scLat.y;
	float z1 = scLat.x;

	float x2 = A.x * A.z * x1 + A.x * A.w * y1 + A.y * z1;
	float y2 = -A.w * x1 + A.z * y1;
	float z2 = -A.y * A.z * x1 - A.y * A.w * y1 + A.x * z1;

	return vec2(-degrees(atan(y2, x2)), -degrees(asin(z2)));
`,
	LambertConformalConicProjection: `
	// A = (lambda0, n, F, rho0), B.x = R
	float phi = radians(lat);
	float lam = radians(lon);
	vec2 scTheta = sinCos(A.y * (lam - A.x));
	// tan(pi/4 + phi/2) > 0 for phi in (-90, 90), so pow() is well defined.
	vec2 scHalf = sinCos(PI * 0.25 + phi * 0.5);
	float p = A.z / pow(scHalf.x / scHalf.y, A.y);
	return vec2(B.x * p * scTheta.x, B.x * (A.w - p * scTheta.y));
`,
	LambertAzimuthalEqualAreaProjection: `
	// A = (lambda0, sinPhi1, cosPhi1, R)
	float phi = radians(lat);
	float lam = radians(lon);
	vec2 scPhi = sinCos(phi);
	vec2 scLam = sinCos(lam - A.x);
	float k = sqrt(2.0 / (1.0 + A.y * scPhi.x + A.z * scPhi.y * scLam.y));
	return vec2(A.w * k * scPhi.y * scLam.x, A.w * k * (A.z * scPhi.x - A.y * scPhi.y * scLam.y));
`,
	StereographicProjection: `
	// A = (lambda0, sinPhi1, cosPhi1, R)
	float phi = radians(lat);
	float lam = radians(lon);
	vec2 scPhi = sinCos(phi);
	vec2 scLam = sinCos(lam - A.x);
	float k = (2.0 * A.w) / (1.0 + A.y * scPhi.x + A.z * scPhi.y * scLam.y);
	return vec2(k * scPhi.y * scLam.x, k * (A.z * scPhi.x - A.y * scPhi.y * scLam.y));
`
};

const INTERP_FN_NAMES: Record<InterpolationMethod, string> = {
	nearest: 'interpNearest',
	linear: 'interpLinear',
	cubic: 'interpCubic',
	monotone: 'interpMonotone'
};

// ─── Per-layer code generation ───────────────────────────────────────────────

/** Uniform names a layer's generated code uses, in renderer upload order. */
export const layerUniformNames = (
	i: number
): {
	values: string;
	n: string;
	origin: string;
	delta: string;
	flags: string;
	projA: string;
	projB: string;
	gauss: string;
	pack: string;
	reveal: string;
} => ({
	values: `u_values${i}`,
	n: `u_n${i}`,
	origin: `u_origin${i}`,
	delta: `u_delta${i}`,
	flags: `u_flags${i}`,
	projA: `u_projA${i}`,
	projB: `u_projB${i}`,
	gauss: `u_gauss${i}`,
	pack: `u_pack${i}`,
	reveal: `u_reveal${i}`
});

const generateLayer = (
	i: number,
	layer: LayerShaderSpec,
	interpolation: InterpolationMethod,
	vector: boolean,
	/** The only or the coarsest layer: the one samples stay on (g_stayOnGrid). */
	coarsest = true
): string => {
	const u = layerUniformNames(i);
	const parts: string[] = [];

	parts.push(`uniform sampler2D ${u.values};`);

	if (layer.gridKind === 'gaussian') {
		// (latitudeLines, nxStart, texWidth, texelCount)
		parts.push(`uniform ivec4 ${u.gauss};`);
		const sampleCall =
			interpolation === 'nearest'
				? `gaussSampleNearest(tex, ${u.gauss}, lat, lon)`
				: interpolation === 'linear'
					? `gaussSampleLinear(tex, ${u.gauss}, lat, lon)`
					: `gaussSampleCubic(tex, ${u.gauss}, lat, lon, ${interpolation === 'monotone'})`;
		parts.push(`
float sampleValue${i}(sampler2D tex, float lat, float lon) {
	return ${sampleCall};
}`);
		if (vector) {
			parts.push(`
vec2 sampleVector${i}(sampler2D magnitude, sampler2D direction, float lat, float lon) {
	return gaussSampleLinearVector(magnitude, direction, ${u.gauss}, lat, lon);
}`);
		}
	} else {
		parts.push(`uniform ivec2 ${u.n};`);
		parts.push(`uniform vec2 ${u.origin};`);
		parts.push(`uniform vec2 ${u.delta};`);
		parts.push(`uniform int ${u.pack};`);

		if (layer.gridKind === 'projected') {
			const body = layer.projectionName && PROJECTION_BODIES[layer.projectionName];
			if (!body) {
				throw new Error(`gpu: unsupported projection '${layer.projectionName}'`);
			}
			parts.push(`uniform vec4 ${u.projA};`);
			parts.push(`uniform vec4 ${u.projB};`);
			parts.push(`
vec2 projForward${i}(float lat, float lon) {
	vec4 A = ${u.projA};
	vec4 B = ${u.projB};
${body}}
`);
			// Port of ProjectionGrid.findPointInterpolated().
			parts.push(`
Cell locate${i}(float lat, float lon) {
	Cell c;
	c.ok = false;
	c.x = 0; c.y = 0; c.xf = 0.0; c.yf = 0.0;

	vec2 p = projForward${i}(lat, lon);
	float x = (p.x - ${u.origin}.x) / ${u.delta}.x;
	float y = (p.y - ${u.origin}.y) / ${u.delta}.y;

	if (g_stayOnGrid && ${coarsest}) {
		// short of the last node, where the interpolators run out of neighbours
		x = clamp(x, 0.0, float(${u.n}.x) - 1.001);
		y = clamp(y, 0.0, float(${u.n}.y) - 1.001);
	}
	if (x < 0.0 || x >= float(${u.n}.x) || y < 0.0 || y >= float(${u.n}.y)) return c;

	float xFloor = floor(x);
	float yFloor = floor(y);
	c.x = int(xFloor);
	c.y = int(yFloor);
	c.xf = x - xFloor;
	c.yf = y - yFloor;
	c.ok = true;
	return c;
}
GridMeta meta${i}() { GridMeta m; m.n = ${u.n}; m.lonWrap = false; m.pack = ${u.pack}; return m; }
`);
		} else {
			// Port of RegularGrid.locate() including the ICON "last cell double
			// width" hack. flags = (lonWrap, wrapLastCellDouble).
			parts.push(`uniform ivec2 ${u.flags};`);
			parts.push(`
Cell locate${i}(float lat, float lon) {
	Cell c;
	c.ok = false;
	c.x = 0; c.y = 0; c.xf = 0.0; c.yf = 0.0;

	float xRaw = (lon - ${u.origin}.x) / ${u.delta}.x;
	float yRaw = (lat - ${u.origin}.y) / ${u.delta}.y;

	if (g_stayOnGrid && ${coarsest}) {
		// short of the last node, where the interpolators run out of neighbours
		yRaw = clamp(yRaw, 0.0, float(${u.n}.y) - 1.001);
		if (${u.flags}.x == 0) xRaw = clamp(xRaw, 0.0, float(${u.n}.x) - 1.001);
	}
	if (yRaw < 0.0 || yRaw >= float(${u.n}.y)) return c;
	if (${u.flags}.x == 0 && (xRaw < 0.0 || xRaw >= float(${u.n}.x))) return c;
	// Wrap grids fold by their period in steps (nx + 1 on ICON, whose seam
	// cell is double width). Longitudes just west of the origin (e.g. the
	// half-block shifted origin of the downsampled contour grid) land at
	// negative xRaw. A longitude a whole period past the origin belongs to a
	// sample the wind's drift carried across the seam, and continues at
	// column 0: left where it is, it would extrapolate from the last column.
	// xRaw from nx up to the period is the second half of the seam cell and
	// keeps interpolating towards column 0 instead of restarting at it.
	if (${u.flags}.x == 1) {
		float period = 360.0 / abs(${u.delta}.x);
		if (xRaw < 0.0) xRaw += period;
		else if (xRaw >= period) xRaw -= period;
	}

	float yFloor = floor(yRaw);
	c.y = int(yFloor);
	c.yf = yRaw - yFloor;

	float xFloor = min(floor(xRaw), float(${u.n}.x) - 1.0);
	c.x = int(xFloor);
	// The seam cell spans two steps, so its fraction runs over both.
	float cellSteps = (${u.flags}.y == 1 && xRaw >= float(${u.n}.x) - 1.0) ? 2.0 : 1.0;
	c.xf = (xRaw - xFloor) / cellSteps;
	c.ok = true;
	return c;
}
GridMeta meta${i}() { GridMeta m; m.n = ${u.n}; m.lonWrap = ${u.flags}.x == 1; m.pack = ${u.pack}; return m; }
`);
		}

		parts.push(`
float sampleValue${i}(sampler2D tex, float lat, float lon) {
	Cell c = locate${i}(lat, lon);
	if (!c.ok) return MISSING;
	return ${INTERP_FN_NAMES[interpolation]}(tex, meta${i}(), c);
}`);
		if (vector) {
			parts.push(`
vec2 sampleVector${i}(sampler2D magnitude, sampler2D direction, float lat, float lon) {
	Cell c = locate${i}(lat, lon);
	if (!c.ok) return vec2(MISSING);
	return interpLinearVector(magnitude, direction, meta${i}(), c);
}`);
		}
	}

	return parts.join('\n');
};

// ─── Sampling library (shared with the particle-update pass) ─────────────────

/** The layer stack + interpolation subset of a spec that samplingSource needs. */
export interface SamplingShaderSpec {
	layers: LayerShaderSpec[];
	interpolation: InterpolationMethod;
	/**
	 * Also emit `blendedVector`: the same composite over magnitude + direction
	 * texture pairs, returned as east/north components. Always linear, whatever
	 * `interpolation` the scalar samplers use.
	 */
	vector?: boolean;
	/**
	 * Read the pairs of `blendedVector` on grids of their own, one per layer:
	 * a wind is kept at fewer points than the field it carries. They follow the
	 * layers in the uniform names, that of layer i as `layers.length + i`.
	 */
	vectorGrids?: LayerShaderSpec[];
}

/**
 * The sampling library for a layer stack: common helpers, one specialised
 * sampler per layer and the texture-parameterised composite
 * `blendedValue(lat, lon, tex0…)`. The fragment shader and the particle-update
 * pass share this, so particles advect through exactly the field the raster
 * shows.
 */
export const samplingSource = (spec: SamplingShaderSpec): string => {
	const layers = spec.layers;
	if (layers.length === 0) {
		throw new Error('gpu: at least one layer required');
	}

	const parts: string[] = [COMMON, BILINEAR_NAN_AWARE, SPLINES];

	const vector = spec.vector === true;
	const vectorGrids = spec.vectorGrids ?? [];
	const grids = [...layers, ...vectorGrids];
	const rect = grids.some((l) => l.gridKind !== 'gaussian');
	const gaussian = grids.some((l) => l.gridKind === 'gaussian');
	if (rect) {
		parts.push(RECT_INTERPOLATORS);
	}
	if (gaussian) {
		parts.push(GAUSSIAN_HELPERS + GAUSSIAN_SAMPLERS);
	}
	if (vector) {
		parts.push(VECTOR_HELPERS);
		if (rect) parts.push(rectLinear(VECTOR_LINEAR));
		if (gaussian) parts.push(gaussLinear(VECTOR_LINEAR));
	}

	for (let i = 0; i < layers.length; i++) {
		parts.push(generateLayer(i, layers[i], spec.interpolation, vector, i === layers.length - 1));
	}
	vectorGrids.forEach((grid, i) => {
		parts.push(generateLayer(layers.length + i, grid, 'linear', true));
	});

	// Bottom-up unroll of the layer composite: the coarsest layer seeds the
	// value, each finer layer that covers the point mixes over it. A single
	// plain layer reduces to one sample. Parameterised by the samplers so the
	// temporal path can evaluate the same composite for the previous timestep's
	// textures. Every finer layer's weight is a reveal factor (default 1), so a
	// sub-layer joining or leaving the composite (lazy load, zoom crossing its
	// range) morphs out of the coarser field instead of popping.
	const revealUniforms = layers
		.slice(0, -1)
		.map((_, i) => `uniform float u_reveal${i};`)
		.join('\n');
	if (revealUniforms) parts.push(revealUniforms);
	const texParams = layers.map((_, i) => `, sampler2D tex${i}`).join('');
	const blendLines: string[] = [];
	for (let i = layers.length - 1; i >= 0; i--) {
		const weight = i === layers.length - 1 ? '1.0' : `u_reveal${i}`;
		blendLines.push(`	{
		float v = sampleValue${i}(tex${i}, lat, lon);
		if (!isMissing(v)) {
			value = isMissing(value) ? v : mix(value, v, ${weight});
		}
	}`);
	}
	parts.push(`
float blendedValue(float lat, float lon${texParams}) {
	float value = MISSING;
${blendLines.join('\n')}
	return value;
}`);

	if (vector) {
		const vectorParams = layers
			.map((_, i) => `, sampler2D magnitude${i}, sampler2D direction${i}`)
			.join('');
		const vectorLines: string[] = [];
		for (let i = layers.length - 1; i >= 0; i--) {
			const weight = i === layers.length - 1 ? '1.0' : `u_reveal${i}`;
			const grid = vectorGrids.length > 0 ? layers.length + i : i;
			vectorLines.push(`	{
		vec2 v = sampleVector${grid}(magnitude${i}, direction${i}, lat, lon);
		if (!isMissing(v.x)) {
			value = isMissing(value.x) ? v : mix(value, v, ${weight});
		}
	}`);
		}
		parts.push(`
vec2 blendedVector(float lat, float lon${vectorParams}) {
	vec2 value = vec2(MISSING);
${vectorLines.join('\n')}
	return value;
}`);
	}

	return parts.join('\n');
};

/**
 * Uniform index of the lattice a native ICON mesh takes its drift from: its
 * own values are layer 0 of the draw (see latticeSamplingSource).
 */
export const LATTICE = 1;

/**
 * Linear samplers of one regular grid, scalar and vector, under the uniform
 * names of layer LATTICE: the lattice of a native ICON grid, read by its mesh
 * for the advected blend.
 */
const latticeSamplingSource = [
	COMMON,
	BILINEAR_NAN_AWARE,
	SPLINES,
	RECT_INTERPOLATORS,
	VECTOR_HELPERS,
	rectLinear(VECTOR_LINEAR),
	generateLayer(LATTICE, { gridKind: 'regular' }, 'linear', true)
].join('\n');

// ─── Fragment shader assembly ────────────────────────────────────────────────

export const fragmentSource = (spec: FragmentShaderSpec): string => {
	const layers = spec.layers;
	const single = layers.length === 1;
	// A native ICON grid's value comes from its mesh's fan triangle, not a lookup.
	const latband = layers[0].gridKind === 'latband';

	const parts: string[] = [
		'#version 300 es',
		'precision highp float;',
		'precision highp int;',
		// Samplers default to lowp in GLSL ES: desktop drivers ignore precision,
		// but mobile GPUs honour it and clamp the 3.0e38 missing sentinel read
		// from R32F textures to a finite value that then colours as scale min/max.
		'precision highp sampler2D;'
	];
	// In-shader temporal blend between two timesteps on the same grids.
	const multiTemporal = !single && spec.temporal === true;
	// A mesh has no sampler to read the field with away from its own point,
	// and a composite without previous textures has nothing to carry
	const advect = !latband && spec.advect === true && (single || multiTemporal);
	// ... so a mesh takes the drift from a lattice of its grid (meshAdvectChunk)
	const meshAdvect = latband && spec.advect === true;
	parts.push(
		latband
			? meshAdvect
				? latticeSamplingSource
				: COMMON
			: samplingSource(advect ? { ...spec, vector: true, vectorGrids: layers } : spec)
	);

	const currentArgs = layers.map((_, i) => `, u_values${i}`).join('');
	const prevArgs = single ? ', u_valuesPrev' : layers.map((_, i) => `, u_valuesPrev${i}`).join('');
	const currentValue = latband
		? `latbandValue(${latbandArguments(spec.interpolation, '')})`
		: `blendedValue(lat, lon${currentArgs})`;
	const prevValue = latband
		? `latbandValue(${latbandArguments(spec.interpolation, 'Prev')})`
		: `blendedValue(lat, lon${prevArgs})`;
	// Semi-Lagrangian blend: the air at this point was upwind of it at the
	// previous timestep and will be downwind at the next, so those are the
	// places the two fields are read at. Where the wind or one of the two
	// readings is missing, the plain mix in place stands, and where the field has
	// no value at either timestep there stays none: the wind reaches past the
	// border of the data (utils/thinning.ts), which the drift must not cross.
	const windArgs = layers.map((_, i) => `, u_windMagnitude${i}, u_windDirection${i}`).join('');
	const advectChunk = advect
		? `
		vec2 wind = blendedVector(lat, lon${windArgs});
		if (!isMissing(wind.x) && !(isMissing(value) && isMissing(vPrev))) {
			// degrees of longitude per degree of latitude; the poles are left alone
			float narrowing = max(cos(radians(lat)), 0.2);
			g_stayOnGrid = true;
			float vUp = blendedValue(
				lat - wind.y * u_advect.x, lon - wind.x * u_advect.x / narrowing${prevArgs});
			float vDown = blendedValue(
				lat + wind.y * u_advect.y, lon + wind.x * u_advect.y / narrowing${currentArgs});
			g_stayOnGrid = false;
			if (!isMissing(vUp) && !isMissing(vDown)) {
				vPrev = vUp;
				value = vDown;
			}
		}`
		: '';
	// A mesh draws the blend in place, from its own cells, and adds what the
	// drift changes about it: the advected blend less the blend in place, both
	// read from the lattice of the grid. At either end of the blend the two are
	// the same and nothing is added, so the mesh shows its timesteps exactly as
	// it does without a wind.
	const meshAdvectChunk = meshAdvect
		? `
		vec2 wind = sampleVector${LATTICE}(u_latticeWindMagnitude, u_latticeWindDirection, lat, lon);
		if (!isMissing(value) && !isMissing(wind.x)) {
			float narrowing = max(cos(radians(lat)), 0.2);
			g_stayOnGrid = true;
			float vUp = sampleValue${LATTICE}(
				u_latticePrev, lat - wind.y * u_advect.x, lon - wind.x * u_advect.x / narrowing);
			float vDown = sampleValue${LATTICE}(
				u_latticeValues, lat + wind.y * u_advect.y, lon + wind.x * u_advect.y / narrowing);
			g_stayOnGrid = false;
			float hereFrom = sampleValue${LATTICE}(u_latticePrev, lat, lon);
			float hereTo = sampleValue${LATTICE}(u_latticeValues, lat, lon);
			if (!isMissing(vUp) && !isMissing(vDown) && !isMissing(hereFrom) && !isMissing(hereTo)) {
				value += mix(vUp, vDown, u_mix) - mix(hereFrom, hereTo, u_mix);
			}
		}`
		: '';
	const meshAdvectUniforms = meshAdvect
		? `
// The field of both timesteps and the wind that carries it, on the lattice of
// the grid: speed in m/s, and where it comes from.
uniform sampler2D u_latticeValues;
uniform sampler2D u_latticePrev;
uniform sampler2D u_latticeWindMagnitude;
uniform sampler2D u_latticeWindDirection;
// Degrees of latitude a wind of 1 m/s covers since the previous timestep (x)
// and until the next one (y).
uniform vec2 u_advect;`
		: '';
	const advectUniforms = advect
		? `
// The wind that carries the field of every layer: speed in m/s, and where it
// comes from.
${layers.map((_, i) => `uniform sampler2D u_windMagnitude${i};\nuniform sampler2D u_windDirection${i};`).join('\n')}
// Degrees of latitude a wind of 1 m/s covers since the previous timestep (x)
// and until the next one (y).
uniform vec2 u_advect;`
		: '';
	const temporal =
		single || multiTemporal
			? `
	if (u_mix < 1.0) {
		float vPrev = ${prevValue};${advectChunk}
		if (!isMissing(value) && !isMissing(vPrev)) {
			value = mix(vPrev, value, u_mix);
		} else if (isMissing(value)) {
			value = vPrev;
		}${meshAdvectChunk}
	}`
			: '';

	const prevUniforms = single
		? // A mesh reads its previous values in the vertex stage.
			(latband ? '' : 'uniform sampler2D u_valuesPrev;\n') +
			'uniform float u_mix; // 0 = previous, 1 = current'
		: multiTemporal
			? layers.map((_, i) => `uniform sampler2D u_valuesPrev${i};`).join('\n') +
				'\nuniform float u_mix; // 0 = previous, 1 = current'
			: '';

	// Contour isolines: uniforms + the fragment chunk. The lines are traced on
	// the contour lattice (contour-field.ts), a smoothed copy of the composite
	// value, through a cubic B-spline: a field without creases, so a line keeps
	// its width and its course across the cells of the grid underneath. The
	// modulo classes mirror the CPU contour style (heavier lines at values
	// divisible by 10/50/100); crowding fades lines out before they alias.
	const contourUniforms = spec.contours
		? `
uniform float u_contourStep;        // > 0: lines at every multiple of it
uniform float u_contourLevels[48];  // explicit levels when count > 0
uniform int u_contourCount;
uniform float u_contourMinGap;      // smallest level spacing, for crowding fade
uniform vec3 u_contourColor;
uniform vec4 u_contourAlpha;        // per class: other, xmod0, xmod1, xmod2
uniform vec4 u_contourWidth;        // line width in px per class
uniform vec3 u_contourMods;
uniform float u_contourOpacity;
uniform sampler2D u_contourField;   // (value, has data) per lattice node
// Mercator of node (0, 0), and nodes per mercator unit.
uniform vec4 u_contourFieldRect;
// Nodes per axis; z = 1 when the lattice wraps around the world.
uniform ivec3 u_contourFieldSize;

bool isLevelMultiple(float level, float modulo) {
	return abs(level - modulo * floor(level / modulo + 0.5)) < 0.01;
}

// Alpha of the line of \`level\` at a pixel whose value is the sum of \`value\`
// (see contourFieldAt). \`perPixel\` is its change a pixel along its gradient
// and \`bend\` how fast that change itself changes; lines \`gap\` apart fade out
// as they crowd below ~4px (the limb of the globe, a steep front zoomed out).
float contourLine(vec2 value, float level, float gap, float perPixel, float bend) {
	float alpha = u_contourAlpha.x;
	float widthPx = u_contourWidth.x;
	if (isLevelMultiple(level, u_contourMods.z)) {
		alpha = u_contourAlpha.w; widthPx = u_contourWidth.w;
	} else if (isLevelMultiple(level, u_contourMods.y)) {
		alpha = u_contourAlpha.z; widthPx = u_contourWidth.z;
	} else if (isLevelMultiple(level, u_contourMods.x)) {
		alpha = u_contourAlpha.y; widthPx = u_contourWidth.y;
	}
	// The base less the level first: both are large and close, the rest small
	float offset = (value.x - level) + value.y;
	float away = abs(offset);
	// Pixels to where the field reaches the level, going straight towards it:
	// the root of away - perPixel * s + curve * s * s / 2. The bend counts
	// where the field flattens out next to a level without reaching it, the
	// edge of an area resting just above one: a slope alone would promise a
	// crossing there and outline the area on every side.
	float curve = sign(offset) * bend;
	float reach = perPixel * perPixel - 2.0 * curve * away;
	if (reach < 0.0) return 0.0;
	float dist = 2.0 * away / max(perPixel + sqrt(reach), 1.0e-30);
	float coverage = clamp(widthPx * 0.5 + 0.75 - dist, 0.0, 1.0);
	return coverage * alpha * smoothstep(2.0, 4.0, gap / max(perPixel, 1.0e-30));
}

// The lattice at a mercator position: \`value\` is the node before it and what
// the spline adds to that (their sum is the value), \`slope\` its change per
// node along x and y, \`bend\` its second derivatives (xx, xy, yy). False
// where one of the sixteen nodes around has no data. The spline runs over the
// differences to that one node: they are small where the values are large (a
// pressure of 1013 hPa changing by thousandths between nodes), so a line keeps
// its place however far the map zooms in, and a field that is level over the
// nodes is level exactly.
bool contourFieldAt(vec2 mercator, out vec2 value, out vec2 slope, out vec3 bend) {
	// Any world copy of the position lands on the lattice of the view
	vec2 p = vec2(mod(mercator.x - u_contourFieldRect.x, 1.0), mercator.y - u_contourFieldRect.y)
		* u_contourFieldRect.zw;
	vec2 cell = floor(p);
	vec2 f = p - cell;
	vec2 f2 = f * f;
	vec2 f3 = f2 * f;
	// The cubic B-spline over four nodes, with its first and second derivative
	vec2 w0[4];
	w0[0] = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
	w0[1] = (3.0 * f3 - 6.0 * f2 + 4.0) / 6.0;
	w0[2] = (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) / 6.0;
	w0[3] = f3 / 6.0;
	vec2 w1[4];
	w1[0] = -0.5 * (1.0 - f) * (1.0 - f);
	w1[1] = 1.5 * f2 - 2.0 * f;
	w1[2] = -1.5 * f2 + f + 0.5;
	w1[3] = 0.5 * f2;
	vec2 w2[4];
	w2[0] = 1.0 - f;
	w2[1] = 3.0 * f - 2.0;
	w2[2] = 1.0 - 3.0 * f;
	w2[3] = f;
	ivec2 first = ivec2(cell) - 1;
	ivec2 size = u_contourFieldSize.xy;
	bool complete = true;
	float base = 0.0;
	value = vec2(0.0);
	slope = vec2(0.0);
	bend = vec3(0.0);
	// The node before the position first: the others are taken relative to it
	for (int n = 0; n < 16; n++) {
		int i = (n + 1) % 4;
		int j = ((n + 5) / 4) % 4;
		ivec2 node = first + ivec2(i, j);
		if (u_contourFieldSize.z == 1) node.x = (node.x % size.x + size.x) % size.x;
		if (node.x < 0 || node.y < 0 || node.x >= size.x || node.y >= size.y) {
			complete = false;
			continue;
		}
		vec2 texel = texelFetch(u_contourField, node, 0).rg;
		if (texel.g < 0.5) complete = false;
		if (n == 0) base = texel.r;
		float difference = texel.r - base;
		value.y += w0[i].x * w0[j].y * difference;
		slope += vec2(w1[i].x * w0[j].y, w0[i].x * w1[j].y) * difference;
		bend += vec3(w2[i].x * w0[j].y, w1[i].x * w1[j].y, w0[i].x * w2[j].y) * difference;
	}
	value.x = base;
	return complete;
}`
		: '';

	const contourApply = spec.contours
		? `
	vec2 contourValue;
	vec2 contourSlope;
	vec3 contourBend;
	if (u_contourOpacity > 0.0
		&& contourFieldAt(v_mercator, contourValue, contourSlope, contourBend)) {
		// Data comes in steps, and a level can be one of them: the field then
		// rests on it over whole areas, where the last bit of every sample
		// decides on which side. A few of those bits up, it counts as above
		// its level throughout, as it does in the tiles (>=), and the line
		// runs along the lower edge of the area only.
		contourValue.y += max(1.0e-6 * abs(contourValue.x), 1.0e-7 * u_contourMinGap);
		float cv = contourValue.x + contourValue.y;
		// Lattice nodes per screen pixel, along the screen's x and y: what
		// turns the slope and the bend of the lattice into those on the screen
		mat2 perPixel = mat2(
			dFdx(v_mercator) * u_contourFieldRect.zw,
			dFdy(v_mercator) * u_contourFieldRect.zw
		);
		// The change of the value per screen pixel: its true length, so a line
		// is as wide running diagonally as along an axis of the screen
		vec2 gradient = contourSlope * perPixel;
		float vw = length(gradient);
		// ... and how that change changes, going along it
		vec2 along = gradient / max(vw, 1.0e-30);
		mat2 hessian = transpose(perPixel)
			* mat2(contourBend.x, contourBend.y, contourBend.y, contourBend.z)
			* perPixel;
		float bend = dot(along, hessian * along);
		float level;
		if (u_contourCount > 0) {
			float dist = 1.0e30;
			level = 0.0;
			for (int i = 0; i < 48; i++) {
				if (i >= u_contourCount) break;
				float d = abs(cv - u_contourLevels[i]);
				if (d < dist) { dist = d; level = u_contourLevels[i]; }
			}
		} else {
			level = u_contourStep * floor(cv / u_contourStep + 0.5);
		}
		float lineA = contourLine(contourValue, level, u_contourMinGap, vw, bend);
		// Where the lines of every step crowd, those of the heavier classes
		// still have room: they are a multiple of the step apart, and stay
		// while the lines between them fade, instead of all going at once.
		if (u_contourCount == 0) {
			for (int k = 0; k < 3; k++) {
				float modulo = u_contourMods[k];
				if (modulo <= u_contourStep || !isLevelMultiple(modulo, u_contourStep)) continue;
				float heavier = modulo * floor(cv / modulo + 0.5);
				lineA = max(lineA, contourLine(contourValue, heavier, modulo, vw, bend));
			}
		}
		lineA *= u_contourOpacity;
		fragColor = vec4(
			u_contourColor * lineA + fragColor.rgb * (1.0 - lineA),
			lineA + fragColor.a * (1.0 - lineA)
		);
	}`
		: '';

	// Polygon clip mask: alpha rasterised in mercator space over the clip
	// bounds (clip-mask.ts). The x delta wraps along the world so quads with
	// natural-direction longitudes beyond 180° still look up correctly.
	const clipMaskUniforms = spec.clipMask
		? `
uniform sampler2D u_clipMask;
// (x0, y0, 1/w, 1/h) of the mask rectangle in mercator [0..1] space.
uniform vec4 u_clipMaskRect;`
		: '';
	const clipMaskCheck = spec.clipMask
		? `
	float clipDx = v_mercator.x - u_clipMaskRect.x;
	clipDx -= floor(clipDx);
	vec2 clipUv = vec2(clipDx * u_clipMaskRect.z, (v_mercator.y - u_clipMaskRect.y) * u_clipMaskRect.w);
	float clipMaskA = (clipUv.x > 1.0 || clipUv.y < 0.0 || clipUv.y > 1.0)
		? 0.0
		: texture(u_clipMask, clipUv).a;
	if (clipMaskA <= 0.004) {
		fragColor = vec4(0.0);
		return;
	}`
		: '';
	const clipMaskApply = spec.clipMask ? '\n	fragColor *= clipMaskA;' : '';

	parts.push(`
${prevUniforms}${advectUniforms}${meshAdvectUniforms}
${contourUniforms}
${clipMaskUniforms}

uniform sampler2D u_lut;
// (min, 1 / (max - min), texcoord offset, texcoord scale) — the last two map
// the normalised position onto texel centres of the 1D LUT.
uniform vec4 u_lutRange;
uniform float u_halfQuantum;
uniform float u_opacity;
// Optional geographic clip: (west, south, east, north), west past east when
// the box crosses the antimeridian; disabled = +-1e9.
uniform vec4 u_clipBounds;

in vec2 v_mercator;
out vec4 fragColor;
${latband ? latbandValueSource(spec.interpolation) : ''}
void main() {
	float lat = mercToLat(v_mercator.y);
	// The quad carries natural-direction longitudes, so antimeridian-crossing
	// grids simply exceed 180 degrees here and stay continuous for the grid math.
	float lon = v_mercator.x * 360.0 - 180.0;

	// Longitude as the offset from the west edge folded into one world, so a
	// box with west past east crosses the antimeridian like the CPU tester's;
	// the disabled sentinel spans more than a world and passes everything.
	float clipSpan = u_clipBounds.z - u_clipBounds.x;
	if (clipSpan < 0.0) clipSpan += 360.0;
	if (lat < u_clipBounds.y || lat > u_clipBounds.w ||
		mod(lon - u_clipBounds.x, 360.0) > clipSpan) {
		fragColor = vec4(0.0);
		return;
	}
${clipMaskCheck}
	float value = ${currentValue};
${temporal}
	// Left untouched rather than cleared: in a composite drawn layer by layer
	// (CompositeTarget) the coarser layer below shows where this one has no data.
	if (isMissing(value)) discard;
${
	spec.field
		? `
	// With the threshold offset of the colours, so the lines run along the
	// edges of the colour bands.
	fragColor = vec4(value + u_halfQuantum, 1.0, 0.0, 1.0);
	return;`
		: ''
}

	float t = clamp((value + u_halfQuantum - u_lutRange.x) * u_lutRange.y, 0.0, 1.0);
	vec4 color = texture(u_lut, vec2(u_lutRange.z + t * u_lutRange.w, 0.5));
	float a = color.a * u_opacity;
	// Premultiplied output: matches both MapLibre's custom layer blend state and
	// the default premultiplied WebGL canvas compositing of a WebGL canvas.
	fragColor = vec4(color.rgb * a, a);
${contourApply}${clipMaskApply}
}`);

	return parts.join('\n');
};
