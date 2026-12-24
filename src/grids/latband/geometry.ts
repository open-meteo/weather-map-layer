// Grid geometry fetched from outside the bundle: a native ICON grid's cell
// centres (centres.ts), the cell index built from them (latband.ts) and its
// triangulation, keyed by the URL of the centres. The main thread loads them
// once through GridFactory.preload, triangulating in a tile worker, and hands
// index and triangulation to the tile workers (WorkerPool.share), which
// register them here before any tile of that grid is rendered.
import { buildLatBand, decodeCellCentres } from './centres';
import { LatBandGrid } from './latband';
import type { LatBandTriangulation } from './triangulation';

export interface GridGeometry {
	/** The cell index (see parseLatBand). */
	buffer: ArrayBufferLike;
	triangulation: LatBandTriangulation;
}

/** Computes a cell index's triangulation; the om protocol runs it in a tile worker. */
export type Triangulator = (buffer: ArrayBufferLike) => Promise<LatBandTriangulation>;

let triangulator: Triangulator = async (buffer) =>
	LatBandGrid.triangulate(
		buffer,
		typeof SharedArrayBuffer !== 'undefined' ? SharedArrayBuffer : ArrayBuffer
	);

export const setTriangulator = (triangulate: Triangulator): void => {
	triangulator = triangulate;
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
	geometries.set(url, geometry);
};

/** Fetches, triangulates and registers a geometry once; concurrent and repeated calls share the work. */
export const loadGeometry = (url: string): Promise<void> => {
	if (geometries.has(url)) return Promise.resolve();
	let load = pending.get(url);
	if (!load) {
		load = (async () => {
			const progress: GridLoadProgress = { url, phase: 'download', loaded: 0, total: 0 };
			try {
				const response = await fetchGeometry(url);
				if (!response.ok) {
					throw new Error(`grid geometry fetch failed (${response.status}): ${url}`);
				}
				progress.total = Number(response.headers.get('Content-Length')) || 0;
				report(progress);
				const chunks: Uint8Array[] = [];
				const reader = response.body!.getReader();
				for (let read = await reader.read(); !read.done; read = await reader.read()) {
					chunks.push(read.value);
					progress.loaded += read.value.byteLength;
					report(progress);
				}
				const file = new Uint8Array(progress.loaded);
				let offset = 0;
				for (const chunk of chunks) {
					file.set(chunk, offset);
					offset += chunk.byteLength;
				}
				// On cross-origin isolated pages a SharedArrayBuffer lets every tile
				// worker use this one index; elsewhere each worker receives a clone.
				const buffer = buildLatBand(
					await decodeCellCentres(file.buffer),
					typeof SharedArrayBuffer !== 'undefined' ? SharedArrayBuffer : ArrayBuffer
				);
				progress.phase = 'triangulate';
				report(progress);
				registerGeometry(url, { buffer, triangulation: await triangulator(buffer) });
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
