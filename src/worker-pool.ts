// @ts-expect-error worker import
import tileWorkerUrl from './worker?worker&url';

import type {
	GridGeometry,
	TilePromise,
	TileRequest,
	TileResult,
	WorkerGeometryRequest,
	WorkerResponse,
	WorkerTriangulateRequest,
	WorkerTriangulateResponse
} from './types';

/**
 * The tile worker ships as its own file next to the module, so it is cached
 * and parsed like any other script instead of being embedded in the bundle.
 * A worker script must be same-origin: when the library itself is loaded
 * cross-origin (e.g. straight from unpkg) the worker is bootstrapped from a
 * same-origin blob that imports the real script.
 */
const createTileWorker = (): Worker => {
	const url = new URL(tileWorkerUrl, import.meta.url);
	if (url.origin === self.location.origin) return new Worker(url);
	const shim = new Blob([`importScripts(${JSON.stringify(url.href)});`], {
		type: 'text/javascript'
	});
	return new Worker(URL.createObjectURL(shim));
};

// Workers a grid's geometry is copied to where it cannot be shared (a page
// that is not cross-origin isolated has no SharedArrayBuffer). Every copy is
// the whole index and mesh, 125 MB for the global ICON grid, so only these
// few workers get one and render the grid's tiles.
const COPIED_GEOMETRY_WORKERS = 2;

export class WorkerPool {
	private workers: Worker[] = [];
	private nextWorker = 0;
	private readonly sharedKeys = new Set<string>();
	/** Geometries that went out as copies (see COPIED_GEOMETRY_WORKERS). */
	private readonly copiedKeys = new Set<string>();
	private nextTriangulation = 0;
	private pendingTriangulations = new Map<
		string,
		{
			resolve: (geometry: GridGeometry) => void;
			reject: (error: Error) => void;
			worker: Worker;
		}
	>();
	/** Stores pending tile requests by key to avoid duplicate requests for the same tile */
	private pendingRequests = new Map<
		string,
		{
			subscribers: Array<{ resolve: (tile: TileResult) => void; reject: (error: Error) => void }>;
			worker: Worker;
		}
	>();

	constructor() {
		if (typeof window === 'undefined' || typeof Worker === 'undefined') {
			// Not in browser, don't create workers
			return;
		}
		// Cap the pool: beyond ~8 workers tile rendering is bandwidth-bound, and
		// every worker holds its own copy of the tile-rendering code in memory.
		const workerCount = Math.min(8, navigator.hardwareConcurrency || 4);
		for (let i = 0; i < workerCount; i++) {
			const worker = createTileWorker();
			worker.onmessage = (message: MessageEvent) => this.handleMessage(message);
			worker.onerror = (error: ErrorEvent) => this.handleError(error);
			this.workers.push(worker);
		}
	}

	/**
	 * Hands a grid's geometry to the workers once, and once more when its
	 * cells' neighbours have been built since (see GridFactory.sharedGeometry):
	 * to every worker where it is shared memory, to a few where it has to be
	 * copied. Messages are delivered in order, so geometry shared before a tile
	 * request is available when the tile renders.
	 */
	public share(key: string, geometry: GridGeometry): void {
		// Only shared memory goes out again: a copy would repeat the whole geometry
		const again =
			geometry.triangulation.cellNeighbours && !(geometry.buffer instanceof ArrayBuffer);
		const shared = again ? `${key}#neighbours` : key;
		if (this.sharedKeys.has(shared)) return;
		this.sharedKeys.add(shared).add(key);
		const message: WorkerGeometryRequest = { type: 'geometry', key, geometry };
		const copied = geometry.buffer instanceof ArrayBuffer;
		if (copied) this.copiedKeys.add(key);
		const workers = copied ? this.workers.slice(0, COPIED_GEOMETRY_WORKERS) : this.workers;
		for (const worker of workers) worker.postMessage(message);
	}

	/**
	 * Builds a grid's geometry from its cell centres file, and its mesh file
	 * where it has one (buildGeometry), in a worker, where the time a large
	 * grid takes does not block the page. The files are handed over, and the
	 * result lives in SharedArrayBuffers where available, so sharing it costs
	 * no copies.
	 */
	public buildGeometry(file: ArrayBuffer, mesh?: ArrayBuffer): Promise<GridGeometry> {
		const worker = this.getNextWorker();
		if (!worker) return Promise.reject(new Error('No workers available (likely running in SSR)'));
		const key = `triangulate:${this.nextTriangulation++}`;
		return new Promise((resolve, reject) => {
			this.pendingTriangulations.set(key, { resolve, reject, worker });
			const message: WorkerTriangulateRequest = { type: 'triangulate', key, file, mesh };
			worker.postMessage(message, mesh ? [file, mesh] : [file]);
		});
	}

	private handleMessage(message: MessageEvent): void {
		if (message.data.type === 'triangulated') {
			const { key, geometry, error } = message.data as WorkerTriangulateResponse;
			const pending = this.pendingTriangulations.get(key);
			this.pendingTriangulations.delete(key);
			if (geometry) pending?.resolve(geometry);
			else pending?.reject(new Error(`Building the grid geometry failed: ${error}`));
			return;
		}
		const data = message.data as WorkerResponse;

		const pending = this.pendingRequests.get(data.key);

		if (!pending) return;

		if (data.type === 'cancelled') {
			pending.subscribers.forEach(({ resolve }) => resolve({ cancelled: true }));
			this.pendingRequests.delete(data.key);
			return;
		}

		if (data.type.startsWith('return')) {
			const originalTile = data.tile;
			const subscribers = pending.subscribers;

			if (subscribers.length > 0) {
				// The first subscriber can receive the original (transferred) buffer.
				const firstSubscriber = subscribers.shift()!;
				firstSubscriber.resolve({ data: originalTile, cancelled: false });

				// All other subscribers must receive a clone.
				subscribers.forEach(({ resolve }) => {
					// Create a copy for each subsequent subscriber.
					// ImageBitmaps are safe to share without cloning.
					// FIXES: DOMException: Worker.postMessage: attempting to access detached ArrayBuffer
					const tile = originalTile instanceof ArrayBuffer ? originalTile.slice(0) : originalTile;
					resolve({ data: tile, cancelled: false });
				});
			}
			this.pendingRequests.delete(data.key);
		}
	}

	private handleError(error: ErrorEvent): void {
		console.error('Error in worker:', error.message, error);
		// An uncaught worker exception carries no request key and the worker will
		// never post a response for it. Reject everything pending on that worker
		// so tiles fail visibly instead of leaving MapLibre waiting forever.
		const worker = error.target instanceof Worker ? error.target : undefined;
		for (const [key, pending] of this.pendingTriangulations) {
			if (worker && pending.worker !== worker) continue;
			pending.reject(new Error(`Worker error while triangulating: ${error.message}`));
			this.pendingTriangulations.delete(key);
		}
		for (const [key, pending] of this.pendingRequests) {
			if (worker && pending.worker !== worker) continue;
			pending.subscribers.forEach(({ reject }) =>
				reject(new Error(`Worker error while rendering tile ${key}: ${error.message}`))
			);
			this.pendingRequests.delete(key);
		}
	}

	/** The next worker in turn, of the first `among` where only those can do the work. */
	public getNextWorker(among = this.workers.length): Worker | undefined {
		if (this.workers.length === 0) return undefined;

		const worker = this.workers[this.nextWorker % Math.min(among, this.workers.length)];
		this.nextWorker = (this.nextWorker + 1) % this.workers.length;
		return worker;
	}

	public requestTile(request: TileRequest): TilePromise {
		if (request.signal?.aborted) {
			return Promise.resolve({ cancelled: true });
		}

		const key = request.key;
		let pending = this.pendingRequests.get(key);

		if (!pending) {
			// A grid whose geometry was copied renders where the copies are
			const copied = request.layers.some(
				({ domain }) => domain.grid.type === 'latband' && this.copiedKeys.has(domain.grid.geometry)
			);
			const worker = this.getNextWorker(copied ? COPIED_GEOMETRY_WORKERS : undefined);
			if (!worker) {
				return Promise.reject(new Error('No workers available (likely running in SSR)'));
			}

			pending = {
				subscribers: [],
				worker
			};
			this.pendingRequests.set(key, pending);

			// Don't send the signal object to the worker (it's not transferable)
			const { signal: _signal, ...requestWithoutSignal } = request;
			worker.postMessage(requestWithoutSignal);
		}

		return new Promise<TileResult>((resolve, reject) => {
			const abortHandler = () => {
				const p = this.pendingRequests.get(key);
				if (!p) return;

				// Remove this subscriber
				const idx = p.subscribers.indexOf(subscriber);
				if (idx !== -1) {
					p.subscribers.splice(idx, 1);
				}

				// Resolve this specific promise as cancelled
				resolve({ cancelled: true });

				// If no more subscribers, cancel the worker task
				if (p.subscribers.length === 0) {
					p.worker.postMessage({ type: 'cancel', key });
					this.pendingRequests.delete(key);
				}
			};

			const removeAbortHandler = () => {
				if (request.signal) {
					request.signal.removeEventListener('abort', abortHandler);
				}
			};

			const subscriber = {
				resolve: (result: TileResult) => {
					removeAbortHandler();
					resolve(result);
				},
				reject: (error: Error) => {
					removeAbortHandler();
					reject(error);
				}
			};

			pending.subscribers.push(subscriber);

			if (request.signal) {
				request.signal.addEventListener('abort', abortHandler, { once: true });
			}
		});
	}
}
