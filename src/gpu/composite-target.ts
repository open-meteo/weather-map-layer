/**
 * Offscreen target for a composite that is drawn layer by layer: one whose
 * layers are native ICON meshes, which cannot share a fragment shader the way
 * lattice grids do. Where a finer layer has data it takes the pixel over from
 * the coarser ones, its transparent colours included, and that only works on
 * a canvas holding nothing but this composite: on the map each layer would
 * blend onto the one below and count twice. So the layers draw here, coarsest
 * first, and the result is composited onto the map premultiplied, exactly
 * like a single draw would have blended.
 */
import { FULLSCREEN_VERTEX, buildProgram } from './program';
import type { ProgramInfo } from './program';
import { COMPOSITE_FRAGMENT } from './surface-target';

export class CompositeTarget {
	private gl: WebGL2RenderingContext;
	private texture: WebGLTexture | null = null;
	private fbo: WebGLFramebuffer | null = null;
	private width = 0;
	private height = 0;
	private composite: ProgramInfo | undefined;
	private vao: WebGLVertexArrayObject | null = null;
	private saved:
		| {
				fbo: WebGLFramebuffer | null;
				viewport: Int32Array;
				blend: [number, number, number, number];
				blendColor: Float32Array;
		  }
		| undefined;

	constructor(gl: WebGL2RenderingContext) {
		this.gl = gl;
	}

	/**
	 * Redirect drawing into the cleared target. Over terrain the surface's
	 * depth texture comes along, so the layers stay depth-tested against it as
	 * the caller has armed them.
	 */
	begin(depth?: WebGLTexture): void {
		const gl = this.gl;
		this.saved = {
			fbo: gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
			viewport: gl.getParameter(gl.VIEWPORT) as Int32Array,
			blend: [
				gl.getParameter(gl.BLEND_SRC_RGB) as number,
				gl.getParameter(gl.BLEND_DST_RGB) as number,
				gl.getParameter(gl.BLEND_SRC_ALPHA) as number,
				gl.getParameter(gl.BLEND_DST_ALPHA) as number
			],
			blendColor: gl.getParameter(gl.BLEND_COLOR) as Float32Array
		};
		this.ensureTarget(gl.drawingBufferWidth, gl.drawingBufferHeight);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth ?? null, 0);
		gl.viewport(0, 0, this.width, this.height);
		gl.clearColor(0, 0, 0, 0);
		gl.clear(gl.COLOR_BUFFER_BIT);
	}

	/**
	 * Blend state for a layer on top of the coarser ones: its fragments
	 * replace what the target holds, by `weight` (1 takes the pixel over, less
	 * fades the layer in or out).
	 */
	replaceBy(weight: number): void {
		const gl = this.gl;
		gl.blendColor(0, 0, 0, weight);
		gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
	}

	/** Composite the target onto the framebuffer that was bound at begin(). */
	end(): void {
		const gl = this.gl;
		const saved = this.saved;
		if (!saved) return;
		this.saved = undefined;
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, null, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, saved.fbo);
		gl.viewport(saved.viewport[0], saved.viewport[1], saved.viewport[2], saved.viewport[3]);
		gl.blendFuncSeparate(...saved.blend);
		gl.blendColor(
			saved.blendColor[0],
			saved.blendColor[1],
			saved.blendColor[2],
			saved.blendColor[3]
		);

		// A screen-space image: the surface it may land on has depth-tested the
		// layers already.
		const depthOn = gl.isEnabled(gl.DEPTH_TEST);
		gl.disable(gl.DEPTH_TEST);
		this.composite ??= buildProgram(
			gl,
			FULLSCREEN_VERTEX,
			COMPOSITE_FRAGMENT,
			'gpu: layer composite'
		);
		gl.useProgram(this.composite.program);
		this.vao ??= gl.createVertexArray();
		gl.bindVertexArray(this.vao);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.texture);
		gl.uniform1i(this.composite.uniforms.get('u_surface') ?? null, 0);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		gl.bindVertexArray(null);
		if (depthOn) gl.enable(gl.DEPTH_TEST);
	}

	dispose(): void {
		const gl = this.gl;
		if (this.texture) gl.deleteTexture(this.texture);
		if (this.fbo) gl.deleteFramebuffer(this.fbo);
		if (this.composite) gl.deleteProgram(this.composite.program);
		if (this.vao) gl.deleteVertexArray(this.vao);
		this.texture = null;
		this.fbo = null;
		this.composite = undefined;
		this.vao = null;
		this.width = 0;
		this.height = 0;
	}

	private ensureTarget(width: number, height: number): void {
		const gl = this.gl;
		if (this.fbo && this.width === width && this.height === height) return;
		if (this.texture) gl.deleteTexture(this.texture);
		if (this.fbo) gl.deleteFramebuffer(this.fbo);
		const texture = gl.createTexture();
		const fbo = gl.createFramebuffer();
		if (!texture || !fbo) throw new Error('gpu: could not create composite target');
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
		this.texture = texture;
		this.fbo = fbo;
		this.width = width;
		this.height = height;
	}
}
