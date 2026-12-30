/**
 * Compiles and links the generated GPU shaders in a real WebGL2 context. The
 * other GPU tests only look at the shader text, so without this a GLSL error
 * in one of the generated variants first shows up in a user's browser.
 *
 * Headless Chromium on its software renderer does the compiling, which needs
 * `npx playwright install --only-shell chromium` once.
 */
import { ARROW_FRAGMENT_SOURCE, arrowVertexSource } from '../gpu/arrows';
import { updateFragmentSource } from '../gpu/particles';
import { FULLSCREEN_VERTEX } from '../gpu/program';
import {
	fragmentSource,
	latbandSmooth,
	latbandVertexSource,
	shaderKey,
	vertexSource
} from '../gpu/shader-source';
import type { LayerShaderSpec, ProjectionShaderData } from '../gpu/shader-source';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';

import type { InterpolationMethod } from '../types';

interface ShaderProgram {
	label: string;
	vertex: string;
	fragment: string;
}

/** Stands in for MapLibre's projection prelude, which only exists on a live map. */
const SHADER_DATA: ProjectionShaderData = {
	variantName: 'test',
	vertexShaderPrelude: `
vec4 projectTile(vec2 p) { return vec4(p, 0.0, 1.0); }
vec4 projectTileFor3D(vec2 p, float elevation) { return vec4(p, elevation, 1.0); }`,
	define: ''
};

const INTERPOLATIONS: InterpolationMethod[] = ['nearest', 'linear', 'cubic', 'monotone'];
const LAYERS: LayerShaderSpec[] = [
	{ gridKind: 'regular' },
	{ gridKind: 'gaussian' },
	{ gridKind: 'projected', projectionName: 'StereographicProjection' },
	{ gridKind: 'projected', projectionName: 'RotatedLatLonProjection' },
	{ gridKind: 'projected', projectionName: 'LambertConformalConicProjection' },
	{ gridKind: 'projected', projectionName: 'LambertAzimuthalEqualAreaProjection' }
];
const SEAMLESS: LayerShaderSpec[] = [LAYERS[4], LAYERS[0], LAYERS[1]];

const shaderPrograms = (): ShaderProgram[] => {
	const programs: ShaderProgram[] = [];
	const rasterVertex = vertexSource(SHADER_DATA);

	for (const interpolation of INTERPOLATIONS) {
		for (const layer of LAYERS) {
			for (const contours of [false, true]) {
				for (const clipMask of [false, true]) {
					const spec = { layers: [layer], interpolation, contours, clipMask };
					programs.push({
						label: `raster ${shaderKey(spec)}`,
						vertex: rasterVertex,
						fragment: fragmentSource(spec)
					});
				}
			}
		}
		// the advected temporal blend, per lattice grid, with the contour lattice it feeds
		for (const layer of LAYERS) {
			for (const field of [false, true]) {
				const spec = { layers: [layer], interpolation, advect: true, field };
				programs.push({
					label: `raster ${shaderKey(spec)}`,
					vertex: rasterVertex,
					fragment: fragmentSource(spec)
				});
			}
		}
		{
			const spec = { layers: SEAMLESS, interpolation, temporal: true, advect: true };
			programs.push({
				label: `raster ${shaderKey(spec)}`,
				vertex: rasterVertex,
				fragment: fragmentSource(spec)
			});
		}
		// the values of the contour lattice, per grid and for a composite
		for (const layers of [...LAYERS.map((layer) => [layer]), SEAMLESS]) {
			const spec = { layers, interpolation, field: true };
			programs.push({
				label: `raster ${shaderKey(spec)}`,
				vertex: rasterVertex,
				fragment: fragmentSource(spec)
			});
		}
		for (const temporal of [false, true]) {
			const spec = { layers: SEAMLESS, interpolation, temporal, contours: true, clipMask: true };
			programs.push({
				label: `raster ${shaderKey(spec)}`,
				vertex: rasterVertex,
				fragment: fragmentSource(spec)
			});
		}
	}

	const particleFields = [...LAYERS.map((layer) => [layer]), SEAMLESS];
	for (const layers of particleFields) {
		const spec = { layers, interpolation: 'linear' as const, vector: true };
		// A seamless composite runs without a temporal blend.
		for (const temporal of layers.length === 1 ? [false, true] : [false]) {
			programs.push({
				label: `particles ${shaderKey({ ...spec, temporal })}`,
				vertex: FULLSCREEN_VERTEX,
				fragment: updateFragmentSource(spec, temporal)
			});
		}
	}

	for (const elevated of [false, true]) {
		programs.push({
			label: `arrows${elevated ? ' on terrain' : ''}`,
			vertex: arrowVertexSource(SHADER_DATA, elevated),
			fragment: ARROW_FRAGMENT_SOURCE
		});
	}
	// A native ICON grid draws its mesh: its own vertex shader per method
	// (the smooth ones carry the cubic patch), flat and over terrain.
	for (const interpolation of INTERPOLATIONS) {
		for (const elevated of [false, true]) {
			for (const contours of [false, true]) {
				const spec = {
					layers: [{ gridKind: 'latband' as const }],
					interpolation,
					contours,
					clipMask: contours,
					// the drift a mesh takes from the lattice of its grid
					advect: contours
				};
				programs.push({
					label: `mesh ${shaderKey(spec)}${elevated ? ' on terrain' : ''}`,
					vertex: latbandVertexSource(SHADER_DATA, elevated, latbandSmooth(interpolation)),
					fragment: fragmentSource(spec)
				});
			}
		}
	}
	{
		const spec = {
			layers: [{ gridKind: 'latband' as const }],
			interpolation: 'linear' as const,
			field: true
		};
		programs.push({
			label: `mesh ${shaderKey(spec)}`,
			vertex: latbandVertexSource(SHADER_DATA, false, false),
			fragment: fragmentSource(spec)
		});
	}
	programs.push({
		label: 'raster on terrain',
		vertex: vertexSource(SHADER_DATA, true),
		fragment: fragmentSource({ layers: [LAYERS[0]], interpolation: 'linear' })
	});

	return programs;
};

describe('gpu shader compilation', () => {
	it(
		'compiles and links every generated shader variant',
		{ timeout: 120_000 },
		async ({ skip }) => {
			const browser = await chromium
				.launch({
					// Chromium no longer falls back to its software renderer by itself.
					args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
					// An X display that is announced but not reachable (containers,
					// sandboxes) leaves the headless browser without a WebGL2 context.
					env: { ...process.env, DISPLAY: '' }
				})
				.catch((error: unknown) => {
					// A machine without the browser skips the test; CI must not, or a
					// missing install step would pass unnoticed.
					if (process.env.CI) throw error;
					return undefined;
				});
			if (!browser) return skip('no Chromium, run: npx playwright install --only-shell chromium');
			try {
				const page = await browser.newPage();
				const failures = await page.evaluate((programs) => {
					const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
					if (!gl) return ['no WebGL2 context'];

					const failures: string[] = [];
					for (const { label, vertex, fragment } of programs) {
						const program = gl.createProgram();
						const shaders = [
							[gl.VERTEX_SHADER, vertex] as const,
							[gl.FRAGMENT_SHADER, fragment] as const
						].map(([type, source]) => {
							const shader = gl.createShader(type)!;
							gl.shaderSource(shader, source);
							gl.compileShader(shader);
							gl.attachShader(program, shader);
							return shader;
						});
						gl.linkProgram(program);
						if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
							const logs = shaders.map((shader) => gl.getShaderInfoLog(shader));
							failures.push(
								`${label}: ${[...logs, gl.getProgramInfoLog(program)].join(' ').trim()}`
							);
						}
						shaders.forEach((shader) => gl.deleteShader(shader));
						gl.deleteProgram(program);
					}
					return failures;
				}, shaderPrograms());

				expect(failures).toEqual([]);
			} finally {
				await browser.close();
			}
		}
	);
});
