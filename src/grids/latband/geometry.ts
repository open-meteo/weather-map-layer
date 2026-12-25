// Grid geometry fetched from outside the bundle: a native ICON grid's cell
// centres (centres.ts) and mesh (mesh.ts), the cell index built from the
// centres (latband.ts) and its triangulation, keyed by the URL of the centres.
// The main thread loads them once through GridFactory.preload, building index
// and triangulation in a tile worker, and hands both to the tile workers
// (WorkerPool.share), which register them here before any tile of that grid
// is rendered.
import { buildLatBand, decodeCellCentres } from './centres';
import { LatBandGrid } from './latband';
import { decodeMesh } from './mesh';
import type { LatBandTriangulation } from './triangulation';

export interface GridGeometry {
	/** The cell index (see parseLatBand). */
	buffer: ArrayBufferLike;
	triangulation: LatBandTriangulation;
}

/**
 * Builds a grid's geometry from its cell centres file: the cell index and its
 * triangulation, in SharedArrayBuffers where available, so that every tile
 * worker can use the one copy. With the grid's mesh file the polygons are
 * read from it; without, the centres are triangulated here, which takes
 * several times as long.
 */
export const buildGeometry = async (
	file: ArrayBuffer,
	mesh?: ArrayBuffer
): Promise<GridGeometry> => {
	const Buffer = typeof SharedArrayBuffer !== 'undefined' ? SharedArrayBuffer : ArrayBuffer;
	const centres = await decodeCellCentres(file);
	const buffer = buildLatBand(centres, Buffer);
	const triangulation = mesh
		? LatBandGrid.meshOf(buffer, await decodeMesh(mesh, centres.lat.length), Buffer)
		: LatBandGrid.triangulate(buffer, Buffer);
	return { buffer, triangulation };
};

/** Builds a geometry from its files; the om protocol does it in a tile worker. */
export type GeometryBuilder = (file: ArrayBuffer, mesh?: ArrayBuffer) => Promise<GridGeometry>;

let builder: GeometryBuilder = buildGeometry;

export const setGeometryBuilder = (build: GeometryBuilder): void => {
	builder = build;
};

/** How far a grid geometry has loaded (see onGridLoadProgress). */
export interface GridLoadProgress {
	/** The geometry's URL. */
	url: string;
	/**
	 * 'download' while the file streams in, 'triangulate' while its mesh is
	 * built (seconds for a global grid), then 'ready' or 'error'.
	 */
	phase: 'download' | 'triangulate' | 'ready' | 'error';
	/** Bytes received so far. */
	loaded: number;
	/** Bytes expected (Content-Length), 0 if unknown. */
	total: number;
}

type ProgressListener = (progress: GridLoadProgress) => void;

const listeners = new Set<ProgressListener>();

/**
 * Calls `listener` while a file-backed grid (native ICON) loads: megabytes to
 * download and a mesh to build, worth a progress display. Returns the
 * unsubscribe.
 */
export const onGridLoadProgress = (listener: ProgressListener): (() => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

const report = (progress: GridLoadProgress): void => {
	for (const listener of listeners) listener({ ...progress });
};

// A file never changes under its URL (a new grid or format gets a new name)
// and can be too large for the HTTP cache, so it is kept in Cache Storage
// where the page has one (secure browser contexts): a later page load reads
// it from there, not the network.
const GEOMETRY_CACHE = 'grid-geometry';

const openCache = async (): Promise<Cache | undefined> => {
	try {
		return await globalThis.caches?.open(GEOMETRY_CACHE);
	} catch {
		return undefined; // storage is blocked, e.g. in a private window
	}
};

const fetchGeometry = async (url: string): Promise<Response> => {
	const cache = await openCache();
	const cached = await cache?.match(url);
	if (cached) return cached;
	const response = await fetch(url);
	// Stored from a copy of the body, so the read keeps its progress
	if (cache && response.ok) cache.put(url, response.clone()).catch(() => {});
	return response;
};

const geometries = new Map<string, GridGeometry>();
const pending = new Map<string, Promise<void>>();

export const getGeometry = (url: string): GridGeometry | undefined => geometries.get(url);

export const registerGeometry = (url: string, geometry: GridGeometry): void => {
	const known = geometries.get(url);
	// A geometry arriving again brings what was built since (its cells'
	// neighbours): the grids made from it keep their triangulation object.
	if (known) Object.assign(known.triangulation, geometry.triangulation);
	else geometries.set(url, geometry);
};

/** A file of a geometry, streamed in while `progress` counts its bytes. */
const download = async (url: string, progress: GridLoadProgress): Promise<ArrayBuffer> => {
	const response = await fetchGeometry(url);
	if (!response.ok) {
		throw new Error(`grid geometry fetch failed (${response.status}): ${url}`);
	}
	progress.total += Number(response.headers.get('Content-Length')) || 0;
	report(progress);
	const chunks: Uint8Array[] = [];
	let size = 0;
	const reader = response.body!.getReader();
	for (let read = await reader.read(); !read.done; read = await reader.read()) {
		chunks.push(read.value);
		size += read.value.byteLength;
		progress.loaded += read.value.byteLength;
		report(progress);
	}
	const file = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		file.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return file.buffer;
};

/**
 * Fetches, builds and registers a geometry once; concurrent and repeated
 * calls share the work. `meshUrl` is the grid's mesh file, fetched alongside
 * the centres at `url`. A grid loads without it too, only slower (see
 * buildGeometry), so a mesh file that cannot be had does not fail the grid.
 */
export const loadGeometry = (url: string, meshUrl?: string): Promise<void> => {
	if (geometries.has(url)) return Promise.resolve();
	let load = pending.get(url);
	if (!load) {
		load = (async () => {
			const progress: GridLoadProgress = { url, phase: 'download', loaded: 0, total: 0 };
			try {
				const [file, mesh] = await Promise.all([
					download(url, progress),
					meshUrl ? download(meshUrl, progress).catch(() => undefined) : undefined
				]);
				progress.phase = 'triangulate';
				report(progress);
				registerGeometry(url, await builder(file, mesh));
				progress.phase = 'ready';
				report(progress);
			} catch (error) {
				progress.phase = 'error';
				report(progress);
				throw error;
			}
		})().finally(() => pending.delete(url));
		pending.set(url, load);
	}
	return load;
};
