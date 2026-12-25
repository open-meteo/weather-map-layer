/**
 * Generates the cell centres files of the native ICON grids (see
 * `src/grids/latband/centres.ts`): what the map downloads to draw a `*_native`
 * domain.
 *
 * The source is the cell index the backend keeps next to each domain for the
 * API's point lookup (`data/<domain>/static/grid.bin`, format LATBAND1). It
 * holds every cell centre as a float32 unit vector with its cell index. This
 * script reads them back into the model's cell order and writes them as small
 * differences, at a metre's precision: about an eighth of the index's size
 * for a limited-area grid, and a 27th for the global one, which repeats itself.
 *
 * One file is written per grid, named after the `geometry` URL of the domains
 * drawn on it, so several domains share a file (ICON and AICON global, the D2
 * variants). Beside it goes the grid's mesh (`src/grids/latband/mesh.ts`),
 * named after their `mesh` URL: the polygons those centres form, triangulated
 * here so that the map does not have to. Upload the output to the directory
 * those URLs point at. A file never changes under its name: a regenerated
 * grid or a new format gets a new one.
 *
 * Usage: npm run generate:native-grids -- <output directory>
 */
import { domainOptions } from '../src/domains';
import {
	type CellCentres,
	buildLatBand,
	decodeCellCentres,
	encodeCellCentres
} from '../src/grids/latband/centres';
import { LatBandGrid, parseLatBand } from '../src/grids/latband/latband';
import { decodeMesh, encodeMesh } from '../src/grids/latband/mesh';
import { NO_CELL, POLYGON_CORNERS } from '../src/grids/latband/triangulation';
import { mkdirSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { deflateRawSync } from 'zlib';

// The data mirror does not serve the static path
const SOURCE = 'https://openmeteo.s3.amazonaws.com/data';
// Units per degree: 1.1 m, well below the half metre of the float32 source
const SCALE = 1e5;
const EARTH_RADIUS_M = 6371229;

/** The centres of a backend LATBAND1 file, in the model's cell order. */
const readBackendIndex = (file: ArrayBuffer): CellCentres => {
	const view = new DataView(file);
	const magic = String.fromCharCode(...new Uint8Array(file, 0, 8));
	if (magic !== 'LATBAND1') throw new Error('Not a LATBAND1 file');
	const count = view.getUint32(12, true);
	const bandCount = view.getUint32(16, true);
	const storedBands = view.getUint32(24, true);
	const buckets = view.getUint32(28, true);
	const global = view.getUint32(36, true) === 1;
	const records = Math.ceil((64 + storedBands * 16 + (buckets + 1) * 4) / 16) * 16;
	const lat = new Int32Array(count);
	const lon = new Int32Array(count);
	for (let r = 0; r < count; r++) {
		const offset = records + r * 16;
		const x = view.getFloat32(offset, true);
		const y = view.getFloat32(offset + 4, true);
		const z = view.getFloat32(offset + 8, true);
		const id = view.getUint32(offset + 12, true);
		// asin of the normalised z: float32 vectors are not exactly unit length
		lat[id] = Math.round(((Math.asin(z / Math.hypot(x, y, z)) * 180) / Math.PI) * SCALE);
		lon[id] = Math.round(((Math.atan2(y, x) * 180) / Math.PI) * SCALE);
		// one name for the antimeridian, the one a decoded file gives it
		if (lon[id] === -180 * SCALE) lon[id] = 180 * SCALE;
	}
	return { scale: SCALE, bandCount, global, lat, lon };
};

/**
 * Checks a written file against its source: decoded and indexed again, every
 * cell has to lie where the backend has it, and in the same bucket unless it
 * sits within the rounding of a bucket edge.
 */
const verify = async (written: Uint8Array, source: ArrayBuffer): Promise<string> => {
	const index = parseLatBand(buildLatBand(await decodeCellCentres(written.buffer as ArrayBuffer)));
	const view = new DataView(source);
	const count = view.getUint32(12, true);
	const storedBands = view.getUint32(24, true);
	const buckets = view.getUint32(28, true);
	if (index.count !== count || index.bands.length !== storedBands) {
		throw new Error('the rebuilt index has another shape than the backend index');
	}
	const records = Math.ceil((64 + storedBands * 16 + (buckets + 1) * 4) / 16) * 16;
	const reverse = records + count * 16;
	// bucket of every source record, from the backend's directory
	const bucketOfRecord = new Uint32Array(count);
	for (let b = 0; b < buckets; b++) {
		const end = view.getUint32(64 + storedBands * 16 + (b + 1) * 4, true);
		for (let r = view.getUint32(64 + storedBands * 16 + b * 4, true); r < end; r++) {
			bucketOfRecord[r] = b;
		}
	}
	let worst = 0;
	let moved = 0;
	for (let b = 0; b < index.directory.length - 1; b++) {
		for (let r = index.directory[b]; r < index.directory[b + 1]; r++) {
			const id = index.ids[r * 4 + 3];
			const sourceRecord = view.getUint32(reverse + id * 4, true);
			const offset = records + sourceRecord * 16;
			const distance = Math.hypot(
				index.records[r * 4] - view.getFloat32(offset, true),
				index.records[r * 4 + 1] - view.getFloat32(offset + 4, true),
				index.records[r * 4 + 2] - view.getFloat32(offset + 8, true)
			);
			worst = Math.max(worst, distance * EARTH_RADIUS_M);
			if (bucketOfRecord[sourceRecord] !== b) moved++;
		}
	}
	if (worst > 2) throw new Error(`a cell centre is ${worst.toFixed(1)} m off its source`);
	return `centres within ${worst.toFixed(2)} m, ${moved} of ${count} cells in a neighbouring bucket`;
};

/** Every polygon's ring of cells from its lowest one on: the same ring reads the same. */
const ringsOf = (polygons: Uint32Array): string[] => {
	const rings: string[] = [];
	for (let ring = 0; ring < polygons.length; ring += POLYGON_CORNERS) {
		const cells = [...polygons.subarray(ring, ring + POLYGON_CORNERS)].filter(
			(cell) => cell !== NO_CELL
		);
		const lowest = cells.indexOf(Math.min(...cells));
		rings.push([...cells.slice(lowest), ...cells.slice(0, lowest)].join());
	}
	return rings;
};

const output = process.argv[2];
if (!output) throw new Error('Usage: npm run generate:native-grids -- <output directory>');
mkdirSync(output, { recursive: true });

// One pair of files per grid, from the first domain drawn on it
const sources = new Map<string, { domain: string; mesh?: string }>();
for (const domain of domainOptions) {
	if (domain.grid.type === 'latband' && !sources.has(domain.grid.geometry)) {
		sources.set(domain.grid.geometry, { domain: domain.value, mesh: domain.grid.mesh });
	}
}

for (const [geometry, { domain, mesh }] of sources) {
	const response = await fetch(`${SOURCE}/${domain}/static/grid.bin`);
	if (!response.ok) throw new Error(`${domain}: grid.bin answered ${response.status}`);
	const source = await response.arrayBuffer();
	const centres = readBackendIndex(source);
	const deflate = (bytes: Uint8Array) => deflateRawSync(bytes, { level: 9 });
	let file = encodeCellCentres(centres, deflate);
	// A global ICON grid numbers its cells through the 20 triangles of the
	// icosahedron, most of them a rotation of the one before
	const triangle = centres.lat.length / 20;
	if (centres.global && Number.isInteger(triangle)) {
		const rotated = encodeCellCentres(centres, deflate, triangle);
		if (rotated.byteLength < file.byteLength) file = rotated;
	}
	const name = basename(new URL(geometry).pathname);
	writeFileSync(join(output, name), file);
	const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(2)} MB`;
	console.log(
		`${name}: ${centres.lat.length} cells of ${domain}, ${megabytes(source.byteLength)} -> ${megabytes(file.byteLength)}; ${await verify(file, source)}`
	);
	if (!mesh) continue;

	// The mesh of the centres as the map reads them back from the file above,
	// so its polygons are the ones the map would find by triangulating itself
	const index = buildLatBand(await decodeCellCentres(file.slice().buffer), ArrayBuffer);
	const { polygons } = LatBandGrid.triangulate(index);
	const meshFile = encodeMesh(polygons, centres.lat.length, deflate);
	const read = LatBandGrid.meshOf(
		index,
		await decodeMesh(meshFile.slice().buffer, centres.lat.length)
	).polygons;
	const expected = new Set(ringsOf(polygons));
	if (read.length !== polygons.length || !ringsOf(read).every((ring) => expected.has(ring))) {
		throw new Error(`${domain}: the mesh file does not give back the triangulation`);
	}
	const meshName = basename(new URL(mesh).pathname);
	writeFileSync(join(output, meshName), meshFile);
	console.log(
		`${meshName}: ${polygons.length / POLYGON_CORNERS} polygons, ${megabytes(meshFile.byteLength)}`
	);
}
