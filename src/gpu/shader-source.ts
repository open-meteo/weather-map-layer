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
	 * Screen-space isolines over the (temporally blended) value field:
	 * `fwidth`-antialiased lines at every multiple of a step, or at explicit
	 * levels. They morph with the value blend, follow the globe and have no
	 * tile seams; labels stay on the CPU contour pipeline.
	 */
	contours?: boolean;
	/**
	 * Polygon clipping: an alpha mask texture rasterised from the clip polygons
	 * in mercator space (see clip-mask.ts), multiplied into the output. The
	 * rectangular u_clipBounds clip stays independent of this.
	 */
	clipMask?: boolean;
}

export const shaderKey = (spec: FragmentShaderSpec): string =>
	spec.layers.map((l) => `${l.gridKind}:${l.projectionName ?? ''}`).join('|') +
	`|${spec.interpolation}${spec.temporal ? '|t' : ''}${spec.contours ? '|ct' : ''}${spec.clipMask ? '|cm' : ''}`;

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

// A native ICON grid's mesh (latband-mesh.ts), drawn without attributes:
// vertex gl_VertexID is corner (gl_VertexID % 3) of triangle gl_VertexID / 3,
// and every corner reads the triangle's three cells and the three across its
// edges, so the fragment shader gets all six (flat) next to its barycentric
// position.
const LATBAND_VERTEX_BODY = `
precision highp int;
precision highp usampler2D;
// Point indices of each triangle, (a, b, c), and of the points across its
// edges (the nearest-centre candidates beyond the corners).
uniform usampler2D u_meshTriangles;
uniform usampler2D u_meshNeighbours;
// Per point: mercator x, mercator y, cell index.
uniform sampler2D u_meshPoints;
// Texels per row of the mesh textures.
uniform int u_meshWidth;
// Cell values in model order, rows of u_valuesWidth texels: the current and
// the previous timestep (same cells, so the temporal blend needs no lookup).
uniform sampler2D u_values0;
uniform sampler2D u_valuesPrev;
uniform int u_valuesWidth;

out vec2 v_mercator;
out vec3 v_bary;
// Corners first, then the points across the edges; positions packed in pairs.
flat out vec3 v_cells;
flat out vec3 v_cellsPrev;
flat out vec3 v_cellsAcross;
flat out vec3 v_cellsAcrossPrev;
flat out vec4 v_p01;
flat out vec4 v_p2q0;
flat out vec4 v_q12;

ivec2 texelOf(int i, int width) {
	return ivec2(i % width, i / width);
}

vec3 pointOf(uint i) {
	return texelFetch(u_meshPoints, texelOf(int(i), u_meshWidth), 0).xyz;
}

vec3 cellValues(sampler2D tex, vec3 a, vec3 b, vec3 c) {
	return vec3(
		texelFetch(tex, texelOf(int(a.z), u_valuesWidth), 0).r,
		texelFetch(tex, texelOf(int(b.z), u_valuesWidth), 0).r,
		texelFetch(tex, texelOf(int(c.z), u_valuesWidth), 0).r
	);
}

void main() {
	int triangle = gl_VertexID / 3;
	int corner = gl_VertexID - 3 * triangle;
	uvec3 t = texelFetch(u_meshTriangles, texelOf(triangle, u_meshWidth), 0).xyz;
	uvec3 n = texelFetch(u_meshNeighbours, texelOf(triangle, u_meshWidth), 0).xyz;
	vec3 a = pointOf(t.x);
	vec3 b = pointOf(t.y);
	vec3 c = pointOf(t.z);
	vec3 d = pointOf(n.x);
	vec3 e = pointOf(n.y);
	vec3 f = pointOf(n.z);
	v_cells = cellValues(u_values0, a, b, c);
	v_cellsPrev = cellValues(u_valuesPrev, a, b, c);
	v_cellsAcross = cellValues(u_values0, d, e, f);
	v_cellsAcrossPrev = cellValues(u_valuesPrev, d, e, f);
	v_p01 = vec4(a.xy, b.xy);
	v_p2q0 = vec4(c.xy, d.xy);
	v_q12 = vec4(e.xy, f.xy);
	v_bary = vec3(corner == 0 ? 1.0 : 0.0, corner == 1 ? 1.0 : 0.0, corner == 2 ? 1.0 : 0.0);
	vec2 pos = corner == 0 ? a.xy : (corner == 1 ? b.xy : c.xy);
	v_mercator = pos;
	// Over terrain the corners sit on the drawn surface (the depth pre-pass),
	// depth-tested against it like the arrows; flat maps just project.
	gl_Position = projectSurfacePoint(vec2(pos.x + u_worldOffset, pos.y));
}
`;

/** Vertex shader of a native ICON grid's mesh (see LATBAND_VERTEX_BODY). */
export const latbandVertexSource = (shaderData: ProjectionShaderData, elevated = false): string =>
	`#version 300 es
${shaderData.vertexShaderPrelude}
${shaderData.define}
${projectPointSource(elevated)}
${LATBAND_VERTEX_BODY}`;

/**
 * The fragment side of a native ICON grid's mesh: the value at the fragment
 * with the CPU tile path's rules (LatBandGrid). 'nearest' is the closest
 * centre — among the triangle's corners and the points across its edges: the
 * Delaunay splits ICON's near-cocircular centre hexagons arbitrarily, and the
 * closest centre to a point in such a triangle is often a neighbour's corner.
 * The other methods interpolate barycentrically over the corners (the dual
 * mesh) and fall back to the closest centre where a cell is missing. Farther
 * than u_acceptRadius from every candidate belongs to no cell.
 */
const latbandValueSource = (interpolation: InterpolationMethod): string => `
uniform float u_acceptRadius; // radians
// Mercator x range this draw covers; a whole-world mesh overlaps its copies.
uniform vec2 u_meshClipX;

in vec3 v_bary;
flat in vec3 v_cells;
flat in vec3 v_cellsPrev;
flat in vec3 v_cellsAcross;
flat in vec3 v_cellsAcrossPrev;
flat in vec4 v_p01;
flat in vec4 v_p2q0;
flat in vec4 v_q12;

float latbandValue(vec3 cells, vec3 across) {
	vec2 m = v_mercator;
	float best = dot(m - v_p01.xy, m - v_p01.xy);
	float nearest = cells.x;
	float q = dot(m - v_p01.zw, m - v_p01.zw);
	if (q < best) { best = q; nearest = cells.y; }
	q = dot(m - v_p2q0.xy, m - v_p2q0.xy);
	if (q < best) { best = q; nearest = cells.z; }
	q = dot(m - v_p2q0.zw, m - v_p2q0.zw);
	if (q < best) { best = q; nearest = across.x; }
	q = dot(m - v_q12.xy, m - v_q12.xy);
	if (q < best) { best = q; nearest = across.y; }
	q = dot(m - v_q12.zw, m - v_q12.zw);
	if (q < best) { best = q; nearest = across.z; }
	// Mercator is conformal: one scale factor turns the distance into radians.
	if (sqrt(best) * 2.0 * PI * cos(radians(mercToLat(m.y))) > u_acceptRadius) {
		return MISSING;
	}${
		interpolation === 'nearest'
			? ''
			: `
	if (!isMissing(cells.x) && !isMissing(cells.y) && !isMissing(cells.z)) {
		return dot(v_bary, cells);
	}`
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
	vector: boolean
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

	if (yRaw < 0.0 || yRaw >= float(${u.n}.y)) return c;
	if (${u.flags}.x == 0 && (xRaw < 0.0 || xRaw >= float(${u.n}.x))) return c;
	// Wrap grids: longitudes just west of the origin (e.g. the half-block
	// shifted origin of the downsampled contour grid) land at negative xRaw;
	// they fold by the grid's period in steps (nx + 1 on ICON, whose seam
	// cell is double width). Only that side folds: xRaw at or past nx is the
	// second half of the seam cell and keeps interpolating towards column 0
	// instead of restarting at it.
	if (${u.flags}.x == 1 && xRaw < 0.0) xRaw += 360.0 / abs(${u.delta}.x);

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
	const rect = layers.some((l) => l.gridKind !== 'gaussian');
	const gaussian = layers.some((l) => l.gridKind === 'gaussian');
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
		parts.push(generateLayer(i, layers[i], spec.interpolation, vector));
	}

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
			vectorLines.push(`	{
		vec2 v = sampleVector${i}(magnitude${i}, direction${i}, lat, lon);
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

// ─── Fragment shader assembly ────────────────────────────────────────────────

export const fragmentSource = (spec: FragmentShaderSpec): string => {
	const layers = spec.layers;
	const single = layers.length === 1;
	// A native ICON grid's value comes from its mesh triangle, not a lookup.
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
	parts.push(latband ? COMMON : samplingSource(spec));

	// In-shader temporal blend between two timesteps on the same grids.
	const multiTemporal = !single && spec.temporal === true;
	const currentArgs = layers.map((_, i) => `, u_values${i}`).join('');
	const prevArgs = single ? ', u_valuesPrev' : layers.map((_, i) => `, u_valuesPrev${i}`).join('');
	const currentValue = latband
		? 'latbandValue(v_cells, v_cellsAcross)'
		: `blendedValue(lat, lon${currentArgs})`;
	const prevValue = latband
		? 'latbandValue(v_cellsPrev, v_cellsAcrossPrev)'
		: `blendedValue(lat, lon${prevArgs})`;
	const temporal =
		single || multiTemporal
			? `
	if (u_mix < 1.0) {
		float vPrev = ${prevValue};
		if (!isMissing(value) && !isMissing(vPrev)) {
			value = mix(vPrev, value, u_mix);
		} else if (isMissing(value)) {
			value = vPrev;
		}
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

	// Contour isolines over the composite value: uniforms + the fragment chunk.
	// The modulo classes mirror the CPU contour style (heavier lines at values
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

bool isLevelMultiple(float level, float modulo) {
	return abs(level - modulo * floor(level / modulo + 0.5)) < 0.01;
}`
		: '';

	const contourApply = spec.contours
		? `
	if (u_contourOpacity > 0.0) {
		float cv = value + u_halfQuantum;
		float level;
		float dist;
		if (u_contourCount > 0) {
			dist = 1.0e30;
			level = 0.0;
			for (int i = 0; i < 48; i++) {
				if (i >= u_contourCount) break;
				float d = abs(cv - u_contourLevels[i]);
				if (d < dist) { dist = d; level = u_contourLevels[i]; }
			}
		} else {
			level = u_contourStep * floor(cv / u_contourStep + 0.5);
			dist = abs(cv - level);
		}
		float lineAlpha = u_contourAlpha.x;
		float widthPx = u_contourWidth.x;
		if (isLevelMultiple(level, u_contourMods.z)) {
			lineAlpha = u_contourAlpha.w; widthPx = u_contourWidth.w;
		} else if (isLevelMultiple(level, u_contourMods.y)) {
			lineAlpha = u_contourAlpha.z; widthPx = u_contourWidth.z;
		} else if (isLevelMultiple(level, u_contourMods.x)) {
			lineAlpha = u_contourAlpha.y; widthPx = u_contourWidth.y;
		}
		float vw = max(contourVW, 1.0e-12);
		float coverage = clamp(widthPx * 0.5 + 0.75 - dist / vw, 0.0, 1.0);
		// Fade out as neighbouring lines crowd below ~7px apart (this also
		// suppresses the huge derivatives at missing-data edges, and rough
		// fields — e.g. orographic noise — where per-pixel gradients flicker).
		coverage *= smoothstep(3.0, 7.0, u_contourMinGap / vw);
		float lineA = coverage * lineAlpha * u_contourOpacity;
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
${prevUniforms}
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
${clipMaskCheck}${
		latband
			? `
	if (v_mercator.x < u_meshClipX.x || v_mercator.x >= u_meshClipX.y) {
		fragColor = vec4(0.0);
		return;
	}`
			: ''
	}
	float value = ${currentValue};
${temporal}
${spec.contours ? '	// Sampled before the divergent return below, so quad derivatives are valid\n	float contourVW = fwidth(value);' : ''}
	if (isMissing(value)) {
		fragColor = vec4(0.0);
		return;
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
