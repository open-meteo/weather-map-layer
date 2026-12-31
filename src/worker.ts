import { PbfWriter } from 'pbf';

import { generateArrows } from './utils/arrows';
import { checkAgainstBounds } from './utils/bounds';
import { clipRasterToPolygons } from './utils/clipping';
import { generateContours, gridCellDegrees } from './utils/contours';
import { generateGridPoints } from './utils/grid-points';
import { halfQuantum, tile2lat, tile2lon } from './utils/math';
import { createSamplers, renderTileLayers } from './utils/samplers';
import { makeColorSampler, makePixelSampler } from './utils/styling';
import { generateWindBarbs } from './utils/wind-barbs';

import { GridFactory } from './grids/index';
import { buildGeometry, registerGeometry } from './grids/latband/geometry';

import type { WorkerRequest, WorkerTriangulateResponse } from './types';

self.onmessage = async (message: MessageEvent<WorkerRequest>): Promise<void> => {
	if (message.data.type === 'geometry') {
		registerGeometry(message.data.key, message.data.geometry);
		return;
	}

	if (message.data.type === 'triangulate') {
		const { key, file, mesh } = message.data;
		let response: WorkerTriangulateResponse;
		const transfer: ArrayBuffer[] = [];
		try {
			const geometry = await buildGeometry(file, mesh);
			response = { type: 'triangulated', key, geometry };
			// shared memory goes by reference, anything else is handed over
			if (geometry.buffer instanceof ArrayBuffer) {
				transfer.push(geometry.buffer);
				for (const array of Object.values(geometry.triangulation)) transfer.push(array.buffer);
			}
		} catch (error) {
			response = { type: 'triangulated', key, error: String(error) };
		}
		postMessage(response, { transfer });
		return;
	}

	const key = message.data.key;

	// Handle cancellation messages
	if (message.data.type === 'cancel') {
		postMessage({ type: 'cancelled', key });
		return;
	}

	const { z, x, y } = message.data.tileIndex;
	const { tileSize, interpolation, colorBlend, colorScale } = message.data.renderOptions;
	const clippingOptions = message.data.clippingOptions;

	// The domains the tile is rendered from, finest-first: at any point the
	// finest one with data there wins. A plain request has a single layer.
	const layers = message.data.layers;
	if (!layers.some((layer) => layer.data.values)) {
		throw new Error('No values provided');
	}
	// A grid whose geometry lives outside the bundle must be fetched before the
	// samplers can build it synchronously.
	await Promise.all(layers.map((layer) => GridFactory.preload(layer.domain.grid)));
	const { sampleThresholdValue, sampleVector, gridSources } = createSamplers(layers, interpolation);

	if (message.data.type == 'getImage') {
		const pixels = tileSize * tileSize;
		// Initialized with zeros
		const rgba = new Uint8ClampedArray(pixels * 4);

		// Reused per-pixel so colour blending doesn't allocate an array per pixel.
		const colorOut: [number, number, number, number] = [0, 0, 0, 0];

		// Specialise the colour lookup to this tile's scale once, hoisting the
		// per-pixel `switch` and the rgba index division out of the inner loop.
		const sampleColor = makeColorSampler(colorScale, colorBlend);
		// Hard colour bands are written a whole pixel at a time (see
		// `makePixelSampler`). A blended colour is worked out for every pixel
		// anyway, and is written channel by channel.
		const samplePixel = colorBlend ? undefined : makePixelSampler(colorScale);
		const rgbaPixels = new Uint32Array(rgba.buffer);

		// Grids with a path for whole tiles (GridInterface.renderTile) fill the
		// tile in one call, far faster than sampling it pixel by pixel below. A
		// composite of such grids is merged from its layers' rasters,
		// finest-first like the samplers; any other composite goes point by
		// point through them. The raster holds raw values, so the threshold
		// offset the samplers apply (see `sampleThresholdValue`) is added per
		// pixel here, with the step of the layer the pixel came from.
		const halfQuanta = layers.map((layer) => halfQuantum(layer.data.scaleFactor));
		const tile = renderTileLayers(gridSources, x, y, z, tileSize, interpolation);

		// Longitude depends only on the column (j), so resolve all tileSize values
		// once up front instead of re-deriving them for every row — turns tileSize²
		// tile2lon() calls (each with its own Math.pow) into tileSize.
		const lons = new Float64Array(tileSize);
		for (let j = 0; j < tileSize; j++) {
			lons[j] = tile2lon(x + (j + 0.5) / tileSize, z);
		}

		for (let i = 0; i < tileSize; i++) {
			// sample at the pixel centre ((i+0.5)/tileSize), not the top-left
			// corner, so the value is registered where the pixel is displayed
			// (fixes the half-pixel up-left shift visible when zooming)
			const lat = tile2lat(y + (i + 0.5) / tileSize, z);

			if (clippingOptions?.bounds)
				if (checkAgainstBounds(lat, clippingOptions.bounds[1], clippingOptions.bounds[3])) continue;

			for (let j = 0; j < tileSize; j++) {
				const ind = j + i * tileSize;
				const lon = lons[j];

				if (clippingOptions?.bounds)
					if (checkAgainstBounds(lon, clippingOptions.bounds[0], clippingOptions.bounds[2]))
						continue;

				// Threshold-offset sample, so colour band edges stay off the
				// quantization grid (see `sampleThresholdValue`).
				const px = tile
					? tile.values[ind] + halfQuanta[tile.layer ? tile.layer[ind] : tile.only]
					: sampleThresholdValue(lat, lon);

				if (!isFinite(px)) continue;
				if (samplePixel) {
					rgbaPixels[ind] = samplePixel(px);
				} else {
					const color = sampleColor(px, colorOut);
					rgba[4 * ind] = color[0];
					rgba[4 * ind + 1] = color[1];
					rgba[4 * ind + 2] = color[2];
					rgba[4 * ind + 3] = 255 * color[3];
				}
			}
		}

		const imageData = new ImageData(rgba, tileSize, tileSize);

		const canvas = new OffscreenCanvas(tileSize, tileSize);
		const context = canvas.getContext('2d');

		if (!context) {
			throw new Error('Could not initialise canvas context');
		}

		context.putImageData(imageData, 0, 0);

		let imageBitmap;
		if (clippingOptions?.polygons) {
			imageBitmap = clipRasterToPolygons(canvas, tileSize, z, x, y, clippingOptions);
		} else {
			imageBitmap = canvas.transferToImageBitmap();
		}

		postMessage({ type: 'returnImage', tile: imageBitmap, key: key }, { transfer: [imageBitmap] });
	} else if (message.data.type == 'getArrayBuffer') {
		// Directions come from the variable's derivation rule, which is the same
		// for every layer of a request, so one layer tells.
		const hasDirections = layers[0].data.directions !== undefined;
		const renderOptions = message.data.renderOptions;

		const pbf = new PbfWriter();

		if (renderOptions.drawGrid) {
			generateGridPoints(pbf, gridSources, x, y, z, clippingOptions);
		}
		if (renderOptions.drawArrows && hasDirections) {
			const draw = renderOptions.arrowStyle === 'barb' ? generateWindBarbs : generateArrows;
			draw(pbf, sampleVector, x, y, z, clippingOptions);
		}
		if (renderOptions.drawContours) {
			// Same threshold-offset sample as the raster, so contours align with
			// the colour band edges.
			generateContours(
				pbf,
				sampleThresholdValue,
				x,
				y,
				z,
				gridCellDegrees(layers[0].domain.grid),
				renderOptions.intervals,
				clippingOptions
			);
		}

		const arrayBuffer = pbf.finish();
		postMessage(
			{ type: 'returnArrayBuffer', tile: arrayBuffer.buffer, key: key },
			{ transfer: [arrayBuffer.buffer] }
		);
	}
};
