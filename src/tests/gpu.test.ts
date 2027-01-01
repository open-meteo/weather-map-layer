import { buildArrowAnchors } from '../gpu/arrows';
import { BlendClock } from '../gpu/blend-clock';
import { LUT_SIZE, buildColorLut } from '../gpu/color-lut';
import { downsampleVectorGrid } from '../gpu/downsample';
import { computeGridUniforms } from '../gpu/grid-uniforms';
import { updateFragmentSource } from '../gpu/particles';
import { copyForUpload } from '../gpu/renderer';
import { valueTextureLayout } from '../gpu/renderer';
import { MISSING_SENTINEL } from '../gpu/shader-source';
import { fragmentSource, latbandVertexSource, vertexSource } from '../gpu/shader-source';
import type { FragmentShaderSpec } from '../gpu/shader-source';
import { getColor } from '../utils/styling';
import { describe, expect, it } from 'vitest';

import type { GridData, InterpolationMethod, RenderableColorScale } from '../types';

const INTERPOLATIONS: InterpolationMethod[] = ['nearest', 'linear', 'cubic', 'monotone'];
const PROJECTIONS: NonNullable<FragmentShaderSpec['layers'][number]['projectionName']>[] = [
	'StereographicProjection',
	'RotatedLatLonProjection',
	'LambertConformalConicProjection',
	'LambertAzimuthalEqualAreaProjection'
];

describe('gpu shader source', () => {
	it('assembles a fragment shader for every grid/interpolation variant', () => {
		for (const interpolation of INTERPOLATIONS) {
			const regular = fragmentSource({ layers: [{ gridKind: 'regular' }], interpolation });
			expect(regular).toContain('void main()');
			expect(regular).toContain('#version 300 es');

			const gaussian = fragmentSource({ layers: [{ gridKind: 'gaussian' }], interpolation });
			expect(gaussian).toContain('gaussSample');

			for (const projectionName of PROJECTIONS) {
				const projected = fragmentSource({
					layers: [{ gridKind: 'projected', projectionName }],
					interpolation
				});
				expect(projected).toContain('void main()');
				expect(projected).toContain('projForward');
			}
		}
	});

	it('assembles the native ICON mesh shaders', () => {
		for (const interpolation of INTERPOLATIONS) {
			const source = fragmentSource({ layers: [{ gridKind: 'latband' }], interpolation });
			const smooth = interpolation !== 'nearest' && interpolation !== 'linear';
			expect(source).toContain(
				smooth ? 'latbandValue(v_fan, v_patchA, v_patchB, v_range)' : 'latbandValue(v_fan)'
			);
			expect(source).not.toContain('blendedValue');
			// Nearest picks a cell, linear interpolates on the fan triangle and the
			// smooth methods follow the cubic patch, held within the ring's values.
			expect(source.includes('dot(v_bary, fan)')).toBe(interpolation !== 'nearest');
			expect(source.includes('clamp(value, range.x, range.y)')).toBe(smooth);

			const vertex = latbandVertexSource(
				{ variantName: 'mercator', vertexShaderPrelude: '', define: '' },
				false,
				smooth
			);
			expect(vertex).toContain('gl_VertexID');
			expect(vertex).toContain('u_meshPolygons');
			expect(vertex.includes('u_meshNeighbours')).toBe(smooth);
		}
	});

	it('assembles a multi-layer seamless shader', () => {
		const source = fragmentSource({
			layers: [
				{ gridKind: 'projected', projectionName: 'LambertConformalConicProjection' },
				{ gridKind: 'regular' },
				{ gridKind: 'gaussian' }
			],
			interpolation: 'linear'
		});
		expect(source).toContain('sampleValue0');
		expect(source).toContain('sampleValue1');
		expect(source).toContain('sampleValue2');
		expect(source).not.toContain('u_mix'); // temporal blend is single-layer only
	});

	it('compiles a temporal variant of the multi-layer seamless shader', () => {
		const layers: FragmentShaderSpec['layers'] = [{ gridKind: 'regular' }, { gridKind: 'regular' }];
		const still = fragmentSource({ layers, interpolation: 'linear' });
		expect(still).not.toContain('u_mix');

		const temporal = fragmentSource({ layers, interpolation: 'linear', temporal: true });
		expect(temporal).toContain('u_valuesPrev0');
		expect(temporal).toContain('u_valuesPrev1');
		expect(temporal).toContain('u_mix');
	});

	it('compiles a contour isoline variant', () => {
		const plain = fragmentSource({ layers: [{ gridKind: 'regular' }], interpolation: 'linear' });
		expect(plain).not.toContain('u_contourLevels');

		const contours = fragmentSource({
			layers: [{ gridKind: 'regular' }],
			interpolation: 'linear',
			contours: true
		});
		expect(contours).toContain('u_contourLevels');
		// traced on the contour lattice, not on the grid's own cells
		expect(contours).toContain(
			'contourFieldAt(v_mercator, contourValue, contourSlope, contourBend)'
		);
		expect(contours).not.toContain('fwidth');
		expect(contours).toContain('u_contourOpacity');
	});

	it('carries the field along the wind through the temporal blend', () => {
		const plain = fragmentSource({ layers: [{ gridKind: 'regular' }], interpolation: 'linear' });
		expect(plain).not.toContain('u_windMagnitude');

		const advected = fragmentSource({
			layers: [{ gridKind: 'gaussian' }],
			interpolation: 'cubic',
			advect: true
		});
		// the previous field upwind, the next one downwind
		expect(advected).toContain('lat - wind.y * u_advect.x');
		expect(advected).toContain('lat + wind.y * u_advect.y');
		// the wind on its own grid, numbered after that of the field
		expect(advected).toContain('sampleVector1(magnitude0, direction0, lat, lon)');
		expect(advected).toContain('uniform ivec4 u_gauss1;');

		// a composite reads the wind of every layer, once it has previous textures to carry
		const layers: FragmentShaderSpec['layers'] = [
			{ gridKind: 'regular' },
			{ gridKind: 'gaussian' }
		];
		const composite = fragmentSource({
			layers,
			interpolation: 'linear',
			temporal: true,
			advect: true
		});
		expect(composite).toContain(
			'blendedVector(lat, lon, u_windMagnitude0, u_windDirection0, u_windMagnitude1, u_windDirection1)'
		);
		expect(composite).toContain('sampleVector2(magnitude0, direction0, lat, lon)');
		expect(composite).toContain('sampleVector3(magnitude1, direction1, lat, lon)');
		expect(fragmentSource({ layers, interpolation: 'linear', advect: true })).not.toContain(
			'u_windMagnitude'
		);
		// a native ICON mesh adds the drift from the lattice of its grid to its blend in place
		const mesh = fragmentSource({
			layers: [{ gridKind: 'latband' }],
			interpolation: 'linear',
			advect: true
		});
		expect(mesh).toContain('value += mix(vUp, vDown, u_mix) - mix(hereFrom, hereTo, u_mix);');
		expect(mesh).toContain('uniform ivec2 u_n1;');
		expect(mesh).not.toContain('u_windMagnitude');
	});

	it('keeps the drift on the coarsest grid of a composite only', () => {
		const held = (layers: FragmentShaderSpec['layers']) => {
			const source = fragmentSource({
				layers,
				interpolation: 'linear',
				temporal: true,
				advect: true
			});
			return layers.map(
				(_, i) => source.split(`Cell locate${i}(`)[1].match(/g_stayOnGrid && (true|false)/)?.[1]
			);
		};
		const regular = { gridKind: 'regular' as const };
		const projected = {
			gridKind: 'projected' as const,
			projectionName: 'LambertConformalConicProjection' as const
		};
		expect(held([projected])).toEqual(['true']);
		// Past the finer grid the coarser field goes on: read at its edge there,
		// the finer one would cover the rest of the map through every blend
		expect(held([projected, regular])).toEqual(['false', 'true']);
	});

	it('writes values instead of colours for the contour lattice', () => {
		const field = fragmentSource({
			layers: [{ gridKind: 'gaussian' }],
			interpolation: 'linear',
			field: true
		});
		// with the threshold offset, so the lines run along the colour bands
		expect(field).toContain('fragColor = vec4(value + u_halfQuantum, 1.0, 0.0, 1.0);');
		expect(field).not.toContain('u_contourLevels');
	});

	it('builds the vertex shader around the map projection prelude', () => {
		// MapLibre's shaderData prelude supplies projectTile, so the same body
		// renders on mercator, globe and the transition between them.
		const withPrelude = vertexSource({
			variantName: 'globe',
			vertexShaderPrelude: 'vec4 projectTile(vec2 p) { return vec4(p, 0.0, 1.0); }',
			define: '#define GLOBE'
		});
		expect(withPrelude).toContain('#define GLOBE');
		expect(withPrelude).toContain('projectPoint(vec2(pos.x + u_worldOffset, pos.y))');
		expect(withPrelude).toContain('return projectTile(pos);');
		expect(withPrelude).not.toContain('u_elevation');

		// Over 3D terrain the vertices lift onto the elevation map.
		const elevated = vertexSource(
			{
				variantName: 'mercator',
				vertexShaderPrelude: 'vec4 projectTile(vec2 p) { return vec4(p, 0.0, 1.0); }',
				define: ''
			},
			true
		);
		expect(elevated).toContain('uniform sampler2D u_elevation;');
		expect(elevated).toContain('projectTileFor3D(pos, elevationAt(');
	});

	it('rejects unknown projections', () => {
		expect(() =>
			fragmentSource({
				layers: [{ gridKind: 'projected', projectionName: undefined }],
				interpolation: 'linear'
			})
		).toThrow(/unsupported projection/);
	});
});

describe('gpu wind particles', () => {
	it('assembles the particle update shader for plain and temporal variants', () => {
		const still = updateFragmentSource(
			{ layers: [{ gridKind: 'regular' }], interpolation: 'linear' },
			false
		);
		// The field is read as the protocol stores it: magnitude + direction
		expect(still).toContain('blendedVector(lat, lon, u_values0, u_directions0)');
		expect(still).toContain('uniform sampler2D u_directions0;');
		expect(still).toContain('componentsOf(readValue(magnitude, m, c.x, c.y)');
		expect(still).not.toContain('u_valuesPrev0');

		const temporal = updateFragmentSource(
			{ layers: [{ gridKind: 'regular' }], interpolation: 'linear' },
			true
		);
		expect(temporal).toContain('uniform sampler2D u_directionsPrev0;');
		expect(temporal).toContain('flow = mix(flowPrev, flow, u_mix);');
	});

	it('assembles a seamless multi-layer particle update shader', () => {
		const source = updateFragmentSource(
			{
				layers: [
					{ gridKind: 'projected', projectionName: 'RotatedLatLonProjection' },
					{ gridKind: 'regular' },
					{ gridKind: 'gaussian' }
				],
				interpolation: 'linear'
			},
			false
		);
		expect(source).toContain(
			'blendedVector(lat, lon, u_values0, u_directions0, u_values1, u_directions1, u_values2, u_directions2)'
		);
		// each grid kind gets its own vector sampler
		expect(source).toContain('vec2 interpLinearVector(');
		expect(source).toContain('vec2 gaussSampleLinearVector(');
	});

	it('declares every sampler once', () => {
		for (const temporal of [false, true]) {
			const source = updateFragmentSource(
				{ layers: [{ gridKind: 'regular' }], interpolation: 'linear' },
				temporal
			);
			const samplers = source.match(/uniform sampler2D \w+;/g) ?? [];
			expect(new Set(samplers).size).toBe(samplers.length);
		}
	});

	it('leaves the raster shader free of the vector samplers', () => {
		const raster = fragmentSource({ layers: [{ gridKind: 'gaussian' }], interpolation: 'linear' });
		expect(raster).not.toContain('componentsOf');
		expect(raster).not.toContain('blendedVector');
	});
});

describe('gpu grid uniforms', () => {
	it('mirrors the RegularGrid constructor for a global ICON-style grid', () => {
		// dwd_icon: global 0.125 degree grid stored one point short of the seam
		const grid: GridData = {
			type: 'regular',
			nx: 2879,
			ny: 1441,
			lonMin: -180,
			latMin: -90,
			dx: 0.125,
			dy: 0.125
		};
		const u = computeGridUniforms(grid, null);
		expect(u.gridKind).toBe('regular');
		expect(u.nx).toBe(2879);
		expect(u.ny).toBe(1441);
		expect(u.originX).toBe(-180);
		expect(u.originY).toBe(-90);
		expect(u.lonWrap).toBe(true);
		expect(u.wrapLastCellDouble).toBe(true);
		// Mercator quad covers the whole world (lat clamped to the mercator range)
		expect(u.quad[0]).toBeCloseTo(0, 5);
		expect(u.quad[1]).toBeCloseTo(0, 5);
		expect(u.quad[3]).toBeCloseTo(1, 5);
	});

	it('applies dimension ranges like the CPU grid', () => {
		const grid: GridData = {
			type: 'regular',
			nx: 100,
			ny: 50,
			lonMin: 0,
			latMin: 0,
			dx: 0.5,
			dy: 0.5
		};
		const u = computeGridUniforms(grid, [
			{ start: 10, end: 40 },
			{ start: 20, end: 80 }
		]);
		expect(u.nx).toBe(60);
		expect(u.ny).toBe(30);
		expect(u.originX).toBe(10); // 0 + 0.5 * 20
		expect(u.originY).toBe(5); // 0 + 0.5 * 10
		expect(u.lonWrap).toBe(false);
	});

	it('precomputes finite projection constants for an LCC grid', () => {
		// ncep_hrrr_conus
		const grid: GridData = {
			type: 'projectedFromBounds',
			nx: 1799,
			ny: 1059,
			latitude: [21.138, 47.8424],
			longitude: [-122.72, -60.918],
			projection: {
				λ0: -97.5,
				ϕ0: 0,
				ϕ1: 38.5,
				ϕ2: 38.5,
				name: 'LambertConformalConicProjection'
			}
		};
		const u = computeGridUniforms(grid, null);
		expect(u.gridKind).toBe('projected');
		expect(u.projectionName).toBe('LambertConformalConicProjection');
		for (const value of [...u.projA, ...u.projB, u.originX, u.originY, u.dx, u.dy]) {
			expect(Number.isFinite(value)).toBe(true);
		}
		expect(u.dx).toBeGreaterThan(0);
	});

	it('packs gaussian grids into a fixed-width texture', () => {
		// O1280-style reduced gaussian grid (ECMWF IFS HRES)
		const latitudeLines = 1280;
		const count = 4 * latitudeLines * (latitudeLines + 9);
		const grid: GridData = {
			type: 'gaussian',
			nx: count,
			ny: 1,
			gaussianGridLatitudeLines: latitudeLines
		};
		const u = computeGridUniforms(grid, null);
		expect(u.gridKind).toBe('gaussian');
		expect(u.gauss[0]).toBe(latitudeLines);
		expect(u.gauss[1]).toBe(0); // nxStart
		expect(u.nx * u.ny).toBeGreaterThanOrEqual(count);
		expect(u.gauss[3]).toBe(u.nx * u.ny); // texel count guard

		// Partial reads shift indices by nxStart, like the GaussianGrid ctor
		const partial = computeGridUniforms(grid, [
			{ start: 0, end: 1 },
			{ start: 1000, end: 501000 }
		]);
		expect(partial.gauss[1]).toBe(1000);
		expect(partial.nx * partial.ny).toBeGreaterThanOrEqual(500000);
	});
});

describe('gpu color lut', () => {
	const scale: RenderableColorScale = {
		type: 'breakpoint',
		unit: '°C',
		breakpoints: [-20, 0, 20, 40],
		colors: [
			[0, 0, 255, 1],
			[0, 255, 0, 1],
			[255, 255, 0, 1],
			[255, 0, 0, 1]
		]
	};

	it('bakes the exact CPU colours at the LUT knots', () => {
		const lut = buildColorLut(scale, false);
		expect(lut.min).toBe(-20);
		expect(lut.max).toBe(40);
		expect(lut.data.length).toBe(LUT_SIZE * 4);

		// First and last texel match the CPU sampler at the domain ends
		const first = getColor(scale, lut.min);
		expect([lut.data[0], lut.data[1], lut.data[2]]).toEqual([first[0], first[1], first[2]]);
		const lastIndex = (LUT_SIZE - 1) * 4;
		const last = getColor(scale, lut.max);
		expect([lut.data[lastIndex], lut.data[lastIndex + 1], lut.data[lastIndex + 2]]).toEqual([
			last[0],
			last[1],
			last[2]
		]);
	});

	it('matches the CPU sampler across the whole domain', () => {
		const lut = buildColorLut(scale, false);
		const step = (lut.max - lut.min) / (LUT_SIZE - 1);
		for (let i = 0; i < LUT_SIZE; i += 37) {
			const value = lut.min + i * step;
			const expected = getColor(scale, value);
			expect(lut.data[4 * i]).toBe(expected[0]);
			expect(lut.data[4 * i + 1]).toBe(expected[1]);
			expect(lut.data[4 * i + 2]).toBe(expected[2]);
			expect(lut.data[4 * i + 3]).toBe(Math.round(255 * expected[3]));
		}
	});

	it('reaches the last colour of a blended scale', () => {
		const lut = buildColorLut(scale, true);
		// The last band is as wide as the one below it, its centre is at 50
		expect(lut.min).toBe(-20);
		expect(lut.max).toBe(50);

		// The shader clamps above the lookup, so the last texel stands for every
		// value beyond it
		const lastIndex = (LUT_SIZE - 1) * 4;
		const beyond = getColor(scale, 1000, true);
		expect(Array.from(lut.data.subarray(lastIndex, lastIndex + 3))).toEqual([
			beyond[0],
			beyond[1],
			beyond[2]
		]);

		const step = (lut.max - lut.min) / (LUT_SIZE - 1);
		for (let i = 0; i < LUT_SIZE; i += 37) {
			const expected = getColor(scale, lut.min + i * step, true);
			expect(lut.data[4 * i]).toBe(Math.trunc(expected[0]));
			expect(lut.data[4 * i + 1]).toBe(Math.trunc(expected[1]));
			expect(lut.data[4 * i + 2]).toBe(Math.trunc(expected[2]));
		}
	});
});

describe('gpu arrow anchors', () => {
	it('keeps anchors on both sides of the antimeridian for a crossing clip box', () => {
		// west past east: the box runs from 170°E over the antimeridian to 170°W
		const anchors = buildArrowAnchors(
			{ minX: 0.9, maxX: 1.1, minY: 0.45, maxY: 0.55 },
			2,
			50,
			[170, -10, -170, 10]
		);
		let east = 0;
		let west = 0;
		for (let i = 0; i < anchors.count; i++) {
			const lon = anchors.positions[i * 2] * 360 - 180;
			const lat =
				(Math.atan(Math.sinh(Math.PI * (1 - 2 * anchors.positions[i * 2 + 1]))) * 180) / Math.PI;
			expect(Math.abs(lat)).toBeLessThanOrEqual(10);
			if (lon >= 170) east++;
			else if (lon <= -170) west++;
			else throw new Error(`anchor outside the clip box at ${lon}`);
		}
		expect(east).toBeGreaterThan(0);
		expect(west).toBeGreaterThan(0);
	});
});

describe('gpu particle field downsampling', () => {
	it('averages a vector field by component and keeps it as magnitude + direction', () => {
		const grid: GridData = { type: 'regular', nx: 4, ny: 4, lonMin: 0, latMin: 0, dx: 1, dy: 1 };
		const g = computeGridUniforms(grid, null);
		const values = new Float32Array(16).fill(10);
		// prettier-ignore
		const directions = new Float32Array([
			350,  10,   90, 270,
			 10, 350,  270,  90,
			180, 180,  NaN, NaN,
			180, NaN,  NaN, NaN
		]);
		const ds = downsampleVectorGrid(values, directions, g, 2);
		expect(ds).toBeDefined();
		// Either side of north averages to north, not to the 180 a mean of the
		// angles would give, and loses the part of the speed that cancels
		expect(ds!.values[0]).toBeCloseTo(10 * Math.cos((10 * Math.PI) / 180), 4);
		expect(Math.min(ds!.directions[0], 360 - ds!.directions[0])).toBeCloseTo(0, 3);
		// Opposing flows cancel
		expect(ds!.values[1]).toBeCloseTo(0, 4);
		// Missing points are left out of the mean; a block without any stays missing
		expect(ds!.values[2]).toBeCloseTo(10, 4);
		expect(ds!.directions[2]).toBeCloseTo(180, 3);
		expect(ds!.values[3]).toBeNaN();
		expect(ds!.directions[3]).toBeNaN();

		// The same copy every frame, so its textures are reused
		expect(downsampleVectorGrid(values, directions, g, 2)!.directions).toBe(ds!.directions);
		expect(downsampleVectorGrid(values, directions, g, 8)).toBeUndefined();
	});

	it('builds the coarse lattice on the same axes, anchored to the uncropped grid', () => {
		const grid: GridData = {
			type: 'regular',
			nx: 100,
			ny: 50,
			lonMin: 0,
			latMin: 0,
			dx: 0.5,
			dy: 0.5
		};
		const full = computeGridUniforms(grid, null);
		const g = computeGridUniforms(grid, [
			{ start: 10, end: 40 },
			{ start: 21, end: 81 }
		]);
		// a southerly whose speed equals the crop's column index
		const values = new Float32Array(g.nx * g.ny);
		for (let i = 0; i < values.length; i++) values[i] = i % g.nx;
		const directions = new Float32Array(values.length).fill(180);

		const ds = downsampleVectorGrid(values, directions, g, 4, [full.originX, full.originY]);
		expect(ds).toBeDefined();
		// blocks start at full-grid column 24 / row 12: 3 and 2 cells into the crop
		expect(ds!.gridUniforms.nx).toBe(Math.floor((60 - 3) / 4));
		expect(ds!.gridUniforms.ny).toBe(Math.floor((30 - 2) / 4));
		expect(ds!.values[0]).toBeCloseTo((3 + 4 + 5 + 6) / 4, 5);
		// coarse cell centres: the mean of the block's points (lon 12..13.5, lat 6..7.5)
		expect(ds!.gridUniforms.originX).toBeCloseTo(12.75, 9);
		expect(ds!.gridUniforms.originY).toBeCloseTo(6.75, 9);
		expect(ds!.gridUniforms.dx).toBe(2);
		expect(ds!.gridUniforms.dy).toBe(2);
		expect(ds!.gridUniforms.lonWrap).toBe(false);
		// a crop too small to coarsen
		expect(
			downsampleVectorGrid(values, directions, g, 32, [full.originX, full.originY])
		).toBeUndefined();
	});

	it('keeps the double-width seam only where the blocks leave two steps of the circle', () => {
		const wrapGrid = (nx: number): GridData => ({
			type: 'regular',
			nx,
			ny: 10,
			lonMin: -180,
			latMin: -9,
			dx: 2,
			dy: 2
		});
		// stored one point short of the seam (ICON-style): the gap stays two steps
		const short = computeGridUniforms(wrapGrid(179), null);
		expect(short.wrapLastCellDouble).toBe(true);
		const calm = new Float32Array(180 * 10);
		const shortDs = downsampleVectorGrid(calm.subarray(0, 179 * 10), calm, short, 4);
		expect(shortDs!.gridUniforms.nx).toBe(44);
		expect(shortDs!.gridUniforms.originX).toBe(-177);
		expect(shortDs!.gridUniforms.lonWrap).toBe(true);
		expect(shortDs!.gridUniforms.wrapLastCellDouble).toBe(true);

		// a full circle (GFS-style): the coarse seam is a single step
		const circle = computeGridUniforms(wrapGrid(180), null);
		expect(circle.wrapLastCellDouble).toBe(false);
		const circleDs = downsampleVectorGrid(calm, calm, circle, 4);
		expect(circleDs!.gridUniforms.nx).toBe(45);
		expect(circleDs!.gridUniforms.lonWrap).toBe(true);
		expect(circleDs!.gridUniforms.wrapLastCellDouble).toBe(false);
	});
});

describe('gpu value texture layout', () => {
	it('keeps grids within MAX_TEXTURE_SIZE as one texel row per grid row', () => {
		expect(valueTextureLayout(2879, 1441, 4096)).toEqual({
			width: 2879,
			height: 1441,
			packed: false
		});
	});

	it('packs grids exceeding MAX_TEXTURE_SIZE row-major into maxSize-wide rows', () => {
		// meteofrance_wave at a world view on a 4096-texel GPU
		expect(valueTextureLayout(4320, 2041, 4096)).toEqual({
			width: 4096,
			height: Math.ceil((4320 * 2041) / 4096),
			packed: true
		});
		// a tall grid packs too
		expect(valueTextureLayout(1796, 2321, 2048)?.packed).toBe(true);
	});

	it('gives up when even the packed texture is too tall', () => {
		expect(valueTextureLayout(2879, 1441, 1024)).toBeUndefined();
	});

	it('unpacks through the GridMeta pack width in the shader', () => {
		const source = fragmentSource({ layers: [{ gridKind: 'regular' }], interpolation: 'linear' });
		expect(source).toContain('uniform int u_pack0;');
		expect(source).toContain('m.pack = u_pack0;');
	});
});

describe('gpu upload copy', () => {
	const copy = (values: number[], start: number, count: number): number[] => {
		const target = new Float32Array(count);
		copyForUpload(new Float32Array(values), start, count, target, new Uint32Array(target.buffer));
		return Array.from(target);
	};
	const missing = Math.fround(MISSING_SENTINEL);

	it('copies the values as they are', () => {
		expect(copy([1.5, -2, 0, -0, 1e-40, 3e37], 0, 6)).toEqual(
			Array.from(new Float32Array([1.5, -2, 0, -0, 1e-40, 3e37]))
		);
		expect(copy([1, 2, 3, 4, 5], 2, 2)).toEqual([3, 4]);
	});

	it('puts the sentinel in place of every value that is not finite', () => {
		expect(copy([1, NaN, Infinity, -Infinity, 2], 0, 5)).toEqual([1, missing, missing, missing, 2]);
	});

	it('fills what lies past the end of the array, as the tail of a packed texture does', () => {
		expect(copy([1, 2, 3], 1, 4)).toEqual([2, 3, missing, missing]);
		expect(copy([1, 2, 3], 5, 2)).toEqual([missing, missing]);
	});
});

describe('gpu blend clock', () => {
	it('runs from 0 to 1 over the duration it was started with', () => {
		const clock = new BlendClock();
		clock.start(400, 1000);
		expect(clock.progress(1000)).toBe(0);
		expect(clock.progress(1100)).toBe(0.25);
		expect(clock.progress(1400)).toBe(1);
		expect(clock.progress(5000)).toBe(1);
	});

	it('is at its end before any blend has started, and for one without a duration', () => {
		const clock = new BlendClock();
		expect(clock.progress(123)).toBe(1);
		clock.start(0, 1000);
		expect(clock.progress(1000)).toBe(1);
	});

	it('keeps a blend that has ended closed when the next one gets longer', () => {
		// An animation on hourly steps restarts its loop with a longer blend: the
		// duration of the layer changes right before the commit, 350 ms into a
		// blend of 350 ms
		const clock = new BlendClock();
		clock.start(350, 1000);
		expect(clock.progress(1350)).toBe(1);
		clock.start(500, 1350);
		expect(clock.progress(1350)).toBe(0);
		expect(clock.progress(1600)).toBe(0.5);
	});
});
