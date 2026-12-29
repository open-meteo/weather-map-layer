/**
 * The field the isolines are traced on: the composite value on a lattice that
 * is fixed in the world, a couple of screen pixels per cell. Where the cells
 * of the grid are smaller than that, the field is sampled finer than the
 * lattice and smoothed lightly (contourSampling): a lattice value then stands
 * for the field around its node rather than for the one grid cell it sits on,
 * which is what keeps a view of the whole world from tracing every cell of
 * rough terrain as a ring of its own. Closer up the lattice holds the field
 * as it is, and the lines run along the edges of the colour bands.
 *
 * The lattice and its sampling are those of the CPU tiles (utils/contours.ts),
 * so the lines drawn from this field run where the labels of those tiles sit.
 *
 * The raster shader writes the values (FragmentShaderSpec.field) through a
 * projection that maps the lattice onto the target; the smoothing, where the
 * grid needs any (contourSampling), and a resolve onto the lattice nodes follow.
 */
import { CONTOUR_CELLS, contourSampling } from '../utils/contours';

import { FULLSCREEN_VERTEX, buildProgram } from './program';
import type { ProgramInfo } from './program';
import type { GpuDrawOptions } from './renderer';
import type { ProjectionShaderData } from './shader-source';

/** Lattice nodes kept around the view: the spline reads two either side. */
const MARGIN = 4;
/** The view snaps to blocks of this many cells, so a pan re-centres the lattice rarely. */
const SNAP = 16;
/** Largest side of the sample texture; a wider view takes a coarser lattice. */
const MAX_SAMPLES = 4096;

/** The resolved lattice as the raster shader reads it (u_contourField*). */
export interface GpuContourField {
	/** RG32F: value and whether the node has data. */
	texture: WebGLTexture;
	/** Mercator [0..1] position of node (0, 0), and nodes per mercator unit. */
	rect: [number, number, number, number];
	/** Nodes per axis. */
	size: [number, number];
	/** The lattice spans the whole world and continues across the antimeridian. */
	wrap: boolean;
}

/** What is in view, in degrees; west past -180 or east past 180 on world copies. */
export interface ContourFieldView {
	zoom: number;
	/** Width of the finest grid cells drawn (gridCellDegrees): decides the sampling. */
	cellDegrees: number;
	west: number;
	east: number;
	south: number;
	north: number;
}

/**
 * Maps mercator onto the target through the main matrix alone: the stand-in
 * for MapLibre's projection prelude while the lattice is drawn.
 */
const FIELD_SHADER_DATA: ProjectionShaderData = {
	variantName: 'contour-field',
	vertexShaderPrelude: `
uniform mat4 u_projection_matrix;
vec4 projectTile(vec2 p) { return u_projection_matrix * vec4(p, 0.0, 1.0); }
vec4 projectTileFor3D(vec2 p, float elevation) { return projectTile(p); }`,
	define: ''
};

const SMOOTH_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_source;
uniform ivec2 u_direction;
// Samples per world along x when the lattice wraps around it, else 0.
uniform int u_wrap;
out vec4 fragColor;
void main() {
	ivec2 size = textureSize(u_source, 0);
	ivec2 at = ivec2(gl_FragCoord.xy);
	float kernel[5] = float[5](1.0, 4.0, 6.0, 4.0, 1.0);
	vec2 sum = vec2(0.0);
	for (int k = -2; k <= 2; k++) {
		ivec2 p = at + k * u_direction;
		p.x = u_wrap > 0 ? (p.x % u_wrap + u_wrap) % u_wrap : clamp(p.x, 0, size.x - 1);
		p.y = clamp(p.y, 0, size.y - 1);
		sum += kernel[k + 2] * texelFetch(u_source, p, 0).rg;
	}
	fragColor = vec4(sum / 16.0, 0.0, 1.0);
}
`;

const RESOLVE_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_source;
// Sample of node (0, 0), and samples per node.
uniform ivec3 u_layout;
out vec4 fragColor;
void main() {
	vec2 s = texelFetch(u_source, u_layout.xy + ivec2(gl_FragCoord.xy) * u_layout.z, 0).rg;
	// Mostly missing surroundings: the data ends here, and so do the lines
	fragColor = s.g > 0.5 ? vec4(s.r / s.g, 1.0, 0.0, 1.0) : vec4(0.0);
}
`;

interface Target {
	texture: WebGLTexture;
	fbo: WebGLFramebuffer;
	width: number;
	height: number;
}

export class ContourField {
	private gl: WebGL2RenderingContext;
	/** Float render targets: without them there is no lattice, and no lines. */
	readonly supported: boolean;
	private samples: [Target | undefined, Target | undefined] = [undefined, undefined];
	private lattice: Target | undefined;
	private smoothProgram: ProgramInfo | undefined;
	private resolveProgram: ProgramInfo | undefined;
	private vao: WebGLVertexArrayObject | null = null;

	constructor(gl: WebGL2RenderingContext) {
		this.gl = gl;
		this.supported = gl.getExtension('EXT_color_buffer_float') !== null;
	}

	/**
	 * Draw the lattice for a view. `draw` renders the composite's values with
	 * the projection and world copies it is handed; the framebuffer, viewport
	 * and the state switched off for it come back as they were.
	 */
	render(
		view: ContourFieldView,
		draw: (projection: GpuDrawOptions['projection'], worldOffsets: number[]) => void
	): GpuContourField | undefined {
		if (!this.supported) return undefined;
		const gl = this.gl;

		// The lattice of the tiles at the view's zoom, or a coarser one where
		// the view (pitched towards the horizon) spans too many of its cells.
		let level = Math.max(0, Math.floor(view.zoom));
		let nodesPerWorld = 0;
		let x0 = 0;
		let x1 = 0;
		let y0 = 0;
		let y1 = 0;
		let wrap = false;
		let sampling = contourSampling(view.cellDegrees, level);
		// Each pass reaches two samples further: what the clamped edge bleeds inwards
		let halo = 0;
		const mercatorY = (lat: number): number => {
			const clamped = Math.max(-85.051129, Math.min(85.051129, lat));
			const sin = Math.sin((clamped * Math.PI) / 180);
			return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
		};
		for (; ; level--) {
			sampling = contourSampling(view.cellDegrees, level);
			halo = 2 * sampling.passes;
			nodesPerWorld = CONTOUR_CELLS * Math.pow(2, level);
			const snapDown = (v: number): number => Math.floor((v - MARGIN) / SNAP) * SNAP;
			const snapUp = (v: number): number => Math.ceil((v + MARGIN) / SNAP) * SNAP;
			x0 = snapDown(((view.west + 180) / 360) * nodesPerWorld);
			x1 = snapUp(((view.east + 180) / 360) * nodesPerWorld);
			y0 = Math.max(0, snapDown(mercatorY(view.north) * nodesPerWorld));
			y1 = Math.min(nodesPerWorld, snapUp(mercatorY(view.south) * nodesPerWorld));
			wrap = x1 - x0 >= nodesPerWorld;
			if (wrap) {
				x0 = 0;
				x1 = nodesPerWorld - 1;
			}
			const widest = Math.max(x1 - x0, y1 - y0) * sampling.supersample + 2 * halo + 1;
			if (widest <= MAX_SAMPLES || level === 0) break;
		}
		if (x1 <= x0 || y1 <= y0) return undefined;

		const supersample = sampling.supersample;
		const haloX = wrap ? 0 : halo;
		const nodesX = x1 - x0 + 1;
		const nodesY = y1 - y0 + 1;
		const samplesX = (nodesX - 1) * supersample + 1 + 2 * haloX + (wrap ? supersample - 1 : 0);
		const samplesY = (nodesY - 1) * supersample + 1 + 2 * halo;
		const a = (this.samples[0] = this.ensureTarget(this.samples[0], samplesX, samplesY));
		const b = (this.samples[1] = this.ensureTarget(this.samples[1], samplesX, samplesY));
		const lattice = (this.lattice = this.ensureTarget(this.lattice, nodesX, nodesY));

		// Mercator of the target's edges: sample k of an axis sits at the centre
		// of texel k, and at (first + k) steps of the sample spacing in the world.
		const step = 1 / (nodesPerWorld * supersample);
		const left = (x0 * supersample - haloX - 0.5) * step;
		const top = (y0 * supersample - halo - 0.5) * step;
		const sx = 2 / (samplesX * step);
		const sy = 2 / (samplesY * step);
		// prettier-ignore
		const matrix = new Float32Array([
			sx, 0, 0, 0,
			0, sy, 0, 0,
			0, 0, 1, 0,
			-1 - left * sx, -1 - top * sy, 0, 1
		]);
		const projection: GpuDrawOptions['projection'] = {
			shaderData: FIELD_SHADER_DATA,
			data: {
				mainMatrix: matrix,
				fallbackMatrix: matrix,
				tileMercatorCoords: [0, 0, 1, 1],
				clippingPlane: [0, 0, 0, 0],
				projectionTransition: 0
			}
		};
		const worldOffsets: number[] = [];
		const right = left + samplesX * step;
		for (let world = Math.floor(left); world <= Math.floor(right); world++) {
			worldOffsets.push(world);
		}

		const saved = {
			fbo: gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
			viewport: gl.getParameter(gl.VIEWPORT) as Int32Array,
			clearColor: gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array
		};
		// Values are written as they are: nothing of the map's own drawing state
		// may blend, test or cull them.
		const switched = [
			gl.BLEND,
			gl.DEPTH_TEST,
			gl.STENCIL_TEST,
			gl.SCISSOR_TEST,
			gl.CULL_FACE
		].filter((capability) => gl.isEnabled(capability));
		for (const capability of switched) gl.disable(capability);
		try {
			gl.bindFramebuffer(gl.FRAMEBUFFER, a.fbo);
			gl.viewport(0, 0, samplesX, samplesY);
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			draw(projection, worldOffsets);

			this.smoothProgram ??= buildProgram(
				gl,
				FULLSCREEN_VERTEX,
				SMOOTH_FRAGMENT,
				'gpu: contour smooth'
			);
			this.resolveProgram ??= buildProgram(
				gl,
				FULLSCREEN_VERTEX,
				RESOLVE_FRAGMENT,
				'gpu: contour resolve'
			);
			this.vao ??= gl.createVertexArray();
			gl.bindVertexArray(this.vao);
			gl.activeTexture(gl.TEXTURE0);

			const smooth = this.smoothProgram;
			gl.useProgram(smooth.program);
			gl.uniform1i(smooth.uniforms.get('u_source') ?? null, 0);
			gl.uniform1i(smooth.uniforms.get('u_wrap') ?? null, wrap ? samplesX : 0);
			for (let pass = 0; pass < sampling.passes; pass++) {
				gl.bindFramebuffer(gl.FRAMEBUFFER, b.fbo);
				gl.bindTexture(gl.TEXTURE_2D, a.texture);
				gl.uniform2i(smooth.uniforms.get('u_direction') ?? null, 1, 0);
				gl.drawArrays(gl.TRIANGLES, 0, 3);
				gl.bindFramebuffer(gl.FRAMEBUFFER, a.fbo);
				gl.bindTexture(gl.TEXTURE_2D, b.texture);
				gl.uniform2i(smooth.uniforms.get('u_direction') ?? null, 0, 1);
				gl.drawArrays(gl.TRIANGLES, 0, 3);
			}

			const resolve = this.resolveProgram;
			gl.useProgram(resolve.program);
			gl.bindFramebuffer(gl.FRAMEBUFFER, lattice.fbo);
			gl.viewport(0, 0, nodesX, nodesY);
			gl.bindTexture(gl.TEXTURE_2D, a.texture);
			gl.uniform1i(resolve.uniforms.get('u_source') ?? null, 0);
			gl.uniform3i(resolve.uniforms.get('u_layout') ?? null, haloX, halo, supersample);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
			gl.bindVertexArray(null);
		} finally {
			gl.bindFramebuffer(gl.FRAMEBUFFER, saved.fbo);
			gl.viewport(saved.viewport[0], saved.viewport[1], saved.viewport[2], saved.viewport[3]);
			gl.clearColor(
				saved.clearColor[0],
				saved.clearColor[1],
				saved.clearColor[2],
				saved.clearColor[3]
			);
			for (const capability of switched) gl.enable(capability);
		}

		return {
			texture: lattice.texture,
			rect: [x0 / nodesPerWorld, y0 / nodesPerWorld, nodesPerWorld, nodesPerWorld],
			size: [nodesX, nodesY],
			wrap
		};
	}

	dispose(): void {
		const gl = this.gl;
		for (const target of [...this.samples, this.lattice]) {
			if (!target) continue;
			gl.deleteTexture(target.texture);
			gl.deleteFramebuffer(target.fbo);
		}
		if (this.smoothProgram) gl.deleteProgram(this.smoothProgram.program);
		if (this.resolveProgram) gl.deleteProgram(this.resolveProgram.program);
		if (this.vao) gl.deleteVertexArray(this.vao);
		this.samples = [undefined, undefined];
		this.lattice = undefined;
		this.smoothProgram = undefined;
		this.resolveProgram = undefined;
		this.vao = null;
	}

	private ensureTarget(target: Target | undefined, width: number, height: number): Target {
		const gl = this.gl;
		if (target && target.width === width && target.height === height) return target;
		if (target) {
			gl.deleteTexture(target.texture);
			gl.deleteFramebuffer(target.fbo);
		}
		const texture = gl.createTexture();
		const fbo = gl.createFramebuffer();
		if (!texture || !fbo) throw new Error('gpu: could not create contour field target');
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, width, height);
		const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
		return { texture, fbo, width, height };
	}
}
