import {
	BlockCache,
	LruBlockCache,
	OmDataType,
	type OmFileReader,
	OmHttpBackendPool
} from '@openmeteo/file-reader';

import {
	type ResolvedDerivation,
	type VariableDerivationRule,
	applyDerivation,
	defaultDerivationRules,
	patternMatches,
	resolveDerivation,
	variableIsAccumulated
} from './derivation-rules';
import type { GribFileReader } from './grib/grib-file-reader';

import type { Data, DimensionRange, Domain } from './types';

/**
 * Configuration options for the WeatherMapLayerFileReader.
 */
export interface FileReaderConfig {
	/**
	 * Whether to read data into SharedArrayBuffers. SAB-backed values are shared
	 * zero-copy with the tile workers instead of being structured-cloned per
	 * tile request. @default true when SharedArrayBuffer is available (cross-origin
	 * isolated page or Node), false otherwise
	 */
	useSAB?: boolean;
	/** Number of retry attempts for failed requests. @default 2 */
	retries?: number;
	/** Whether to validate ETags for cache coherency. @default false */
	eTagValidation?: boolean;

	/**
	 * Block cache implementation to use.
	 * In the browser, pass a `BrowserBlockCache`.
	 * In Node, pass an `LruBlockCache` or any other `BlockCache<string>`.
	 * If omitted, falls back to an in-memory LruBlockCache.
	 */
	cache?: BlockCache<string | bigint>;

	/**
	 * Rules deriving a requested variable from the variables actually stored in
	 * the file (wind speed from u/v components, snowfall from its water
	 * equivalent). A rule matches the requested name and then decides against
	 * the file's variables whether it applies; the first matching rule that
	 * claims the name wins. The list replaces the defaults rather than
	 * extending them: spread `defaultDerivationRules` to keep them.
	 *
	 * Copied once, when the reader is built (the protocol builds its shared
	 * reader on the first request): like the other `fileReaderConfig` fields,
	 * later changes are ignored.
	 *
	 * @default defaultDerivationRules
	 */
	derivationRules?: VariableDerivationRule[];
}

/** What the caller knows about a file beyond its URL, for the derivation rules. */
export interface ReadContext {
	/**
	 * Length of the file's time step in hours: the reader divides the
	 * precipitation family's per-step sums by it, and rules that ask for it
	 * (`usesDeltaTime`) get it. The om protocol passes on the
	 * `delta_time_hours` parameter of the om URL, which the host application
	 * sets from the run's valid times; a direct call has to pass it for such
	 * a variable (`variableUsesDeltaTime`), or the read is rejected.
	 */
	deltaTimeHours?: number;

	/**
	 * The domain the file belongs to, for rules that depend on how a model
	 * stores a quantity (`wave_directions_towards`). The om protocol passes
	 * the domain it resolved from the URL.
	 */
	domain?: Domain;

	/**
	 * Runs [start, end) of the last dimension to read instead of all of it,
	 * for a grid whose cells of a view lie scattered through the array (the
	 * native ICON grids, see LatBandGrid.getCoveringRuns). The arrays keep the
	 * length of the requested ranges, NaN outside the runs, so an index means
	 * the same cell either way. The om protocol passes the runs of the current
	 * bounds.
	 */
	runs?: DimensionRange[];

	/**
	 * Applied to every array read from the file, before a rule derives the
	 * requested variable from them: a field kept at fewer points than it is
	 * read at (utils/thinning.ts) is then derived at those points only.
	 */
	thin?: (values: Float32Array) => Float32Array;
}

/**
 * Whether a data URL names a GRIB index file rather than an `.om` file: an
 * NCEP `.idx` inventory or an ECMWF `.index` file. The suffixes repeat those
 * of the products in grib/grib-product.ts instead of being imported from
 * there: a static import would put the GRIB code into this chunk, and a
 * module shared with the `…/grib` entry would become a chunk of its own that
 * every page fetches.
 */
export const isGribIndexUrl = (url: string): boolean => /\.(?:idx|index)$/.test(url);

export const defaultFileReaderConfig: Required<
	Omit<FileReaderConfig, 'cache' | 'derivationRules'>
> = {
	useSAB: typeof SharedArrayBuffer !== 'undefined',
	retries: 2,
	eTagValidation: false
};

/**
 * Convenience class for reading from OM-files implementing some utility
 * conversions during reading. A URL naming a GRIB index file (`.idx` or
 * `.index`) is read from the indexed GRIB2 file instead, through the same
 * derivation rules.
 */
export class WeatherMapLayerFileReader {
	readonly cache: BlockCache;
	readonly config: Required<Omit<FileReaderConfig, 'cache'>>;
	/** Memoizes one backend per URL, so repeat reads skip the HEAD request. */
	private readonly backendPool: OmHttpBackendPool;
	/**
	 * Reads the GRIB index URLs: the bytes of the messages go through `cache`,
	 * the inventories and decoded fields are its own to keep. Unset until the
	 * first such URL: its code is a chunk of its own, which a page showing
	 * `.om` files only never downloads.
	 */
	private gribReader?: Promise<GribFileReader>;

	constructor(config: FileReaderConfig = {}) {
		this.config = {
			...defaultFileReaderConfig,
			...config,
			// A copy: the list is fixed for the reader's lifetime, so a caller
			// editing its array afterwards cannot change what later reads derive
			// while earlier reads were made with the old rules.
			derivationRules: [...(config.derivationRules ?? defaultDerivationRules)]
		};

		// Use the injected cache, or fall back to an in-memory LRU cache
		this.cache = config.cache ?? new LruBlockCache(32 * 1024, 256);

		this.backendPool = new OmHttpBackendPool({
			backendOptions: {
				eTagValidation: this.config.eTagValidation,
				retries: this.config.retries
			}
		});
	}

	private loadGribReader(): Promise<GribFileReader> {
		this.gribReader ??= import('./grib/grib-file-reader').then(
			({ GribFileReader }) =>
				new GribFileReader({
					useSAB: this.config.useSAB,
					retries: this.config.retries,
					derivationRules: this.config.derivationRules,
					cache: this.cache
				}),
			(error) => {
				// Not kept, so the next read asks for the chunk again
				this.gribReader = undefined;
				throw error;
			}
		);
		return this.gribReader;
	}

	/**
	 * Run `fn` with a reader scoped to `omUrl`. The reader is opened for this
	 * call and disposed afterwards, so the class holds no file state: reads for
	 * different files can never interleave on a shared reader. The backend pool
	 * only memoizes per-URL HTTP metadata (no wasm resources), keeping repeat
	 * opens cheap without reintroducing shared reader state.
	 */
	private withReader<T>(omUrl: string, fn: (reader: OmFileReader) => Promise<T>): Promise<T> {
		return this.backendPool.withReader(omUrl, this.cache, fn);
	}

	private getRanges(ranges: DimensionRange[] | null, dimensions: number[]): DimensionRange[] {
		if (ranges) {
			return ranges;
		} else {
			return [
				{ start: 0, end: dimensions[0] },
				{ start: 0, end: dimensions[1] }
			];
		}
	}

	/**
	 * Reads `ranges` of a variable, or of its last dimension only `runs` (see
	 * ReadContext.runs): each run is read on its own, widened to the file's
	 * chunks, into an array of the full length that is NaN everywhere else,
	 * so no runs at all (a view beside the grid) read nothing. Only a last
	 * dimension standing alone (every other of length one) is read in runs;
	 * runs that leave nothing out are a plain read.
	 */
	private async readArray(
		variableReader: OmFileReader,
		ranges: DimensionRange[],
		runs: DimensionRange[] | undefined,
		signal?: AbortSignal
	): Promise<Float32Array> {
		const last = ranges[ranges.length - 1];
		const alone = ranges.slice(0, -1).every((range) => range.end - range.start === 1);
		const pieces =
			runs && alone ? chunkRuns(runs, last, variableReader.getChunkDimensions()) : undefined;
		if (
			!pieces ||
			(pieces.length === 1 && pieces[0].end - pieces[0].start === last.end - last.start)
		) {
			const bands = decodeBands(ranges, variableReader.getChunkDimensions());
			if (!bands) {
				return (await variableReader.read({
					type: OmDataType.FloatArray,
					ranges,
					intoSAB: this.config.useSAB,
					signal
				})) as Float32Array;
			}
			// A large field is decoded band by band, with the page left to draw a
			// frame in between: decoded in one go, a field of several million
			// values holds the main thread for longer than a frame lasts, which
			// shows as a stutter each time an animation loads a time step. The
			// download comes first and all at once, as a single read would do it.
			await variableReader.readPrefetch({ ranges, signal });
			const size = ranges.reduce((count, range) => count * (range.end - range.start), 1);
			const values = this.config.useSAB
				? new Float32Array(new SharedArrayBuffer(4 * size))
				: new Float32Array(size);
			let offset = 0;
			for (const band of bands.ranges) {
				if (offset > 0) await nextTask();
				const count = (size / bands.extent) * (band.end - band.start);
				await variableReader.readInto({
					type: OmDataType.FloatArray,
					ranges: ranges.map((range, i) => (i === bands.dimension ? band : range)),
					output: values.subarray(offset, offset + count),
					signal
				});
				offset += count;
			}
			return values;
		}
		const length = last.end - last.start;
		const values = this.config.useSAB
			? new Float32Array(new SharedArrayBuffer(4 * length))
			: new Float32Array(length);
		values.fill(NaN);
		// Every run is waited for, also once one has failed: the caller disposes
		// the reader as soon as this returns, under a read still in flight.
		const reads = await Promise.allSettled(
			pieces.map(async (piece) => {
				const part = (await variableReader.read({
					type: OmDataType.FloatArray,
					ranges: [...ranges.slice(0, -1), piece],
					signal
				})) as Float32Array;
				values.set(part, piece.start - last.start);
			})
		);
		const failed = reads.find((read) => read.status === 'rejected');
		if (failed) throw failed.reason;
		return values;
	}

	/**
	 * The first rule claiming `variable` for this file, or undefined when the
	 * variable is read as stored. Only rules whose pattern matches the name are
	 * asked, so a file is not listed for names no rule is interested in.
	 */
	private async resolveFileDerivation(
		reader: OmFileReader,
		variable: string,
		read: ReadContext,
		prefetch = false
	): Promise<ResolvedDerivation | undefined> {
		const rules = this.config.derivationRules;
		if (!rules.some((rule) => patternMatches(rule.pattern, variable))) return undefined;

		const stored = await listRootVariables(reader);
		return resolveDerivation(rules, variable, stored, read.deltaTimeHours, prefetch, read.domain);
	}

	/** Read variable data using a derivation rule. */
	private async readWithDerivationRule(
		reader: OmFileReader,
		derivation: ResolvedDerivation,
		ranges: DimensionRange[] | null,
		signal?: AbortSignal,
		{ runs, thin = (values) => values }: ReadContext = {}
	): Promise<Data> {
		const { sourceVars } = derivation;
		// Get readers for source variables (each can hit the network for its
		// metadata block, so resolve them concurrently). allSettled rather than
		// all, so a child created by one lookup still reaches the cleanup below
		// when a sibling lookup rejects.
		const results = await Promise.allSettled(
			sourceVars.map((sourceVar) => reader.getChildByName(sourceVar))
		);
		const sourceReaders = results.map((result) =>
			result.status === 'fulfilled' ? result.value : undefined
		);

		try {
			results.forEach((result, i) => {
				if (result.status === 'rejected') {
					throw result.reason;
				}
				if (!result.value) {
					throw new Error(`Source variable ${sourceVars[i]} not found`);
				}
			});

			// The first source variable defines the read geometry; a rule combines
			// variables of one file, which share their dimensions.
			const dimensions = sourceReaders[0]!.getDimensions();
			const readRanges = this.getRanges(ranges, dimensions);

			const sourceData = await Promise.all(
				sourceReaders.map(async (sourceReader) =>
					thin(await this.readArray(sourceReader!, readRanges, runs, signal))
				)
			);

			return applyDerivation(
				derivation,
				sourceData,
				sourceReaders[0]!.scaleFactor(),
				this.config.useSAB
			);
		} finally {
			// Child readers hold their own wasm allocations; disposing the scoped
			// root reader does not free them.
			sourceReaders.forEach((sourceReader) => sourceReader?.dispose());
		}
	}

	/**
	 * Read a single variable directly (no derivation).
	 */
	private async readSimpleVariable(
		reader: OmFileReader,
		variable: string,
		ranges: DimensionRange[] | null,
		signal?: AbortSignal,
		{ runs, thin = (values) => values }: ReadContext = {}
	): Promise<Data> {
		const variableReader = await reader.getChildByName(variable);
		if (!variableReader) {
			throw new Error(`Variable: ${variable} not found`);
		}

		try {
			const dimensions = variableReader.getDimensions();
			const readRanges = this.getRanges(ranges, dimensions);

			const values = thin(await this.readArray(variableReader, readRanges, runs, signal));

			return { values, directions: undefined, scaleFactor: variableReader.scaleFactor() };
		} finally {
			variableReader.dispose();
		}
	}

	/**
	 * Read a specific variable from the given .om file. Implements on the fly
	 * conversion for some variables, e.g. uv components are converted to speed
	 * and direction. Selecting the file and reading from it is a single atomic
	 * step, so concurrent reads of different files cannot interleave.
	 *
	 * @param omUrl The .om file URL to read from, or the index URL of an indexed GRIB2 file.
	 * @param variable The variable to read.
	 * @param ranges The ranges to read. If null, all dimensions are read.
	 * @param signal Optional AbortSignal
	 * @param read What is known about the file beyond its URL (the time step)
	 * @returns Promise resolving to data object containing values and optional directions
	 */
	async readVariable(
		omUrl: string,
		variable: string,
		ranges: DimensionRange[] | null = null,
		signal?: AbortSignal,
		read: ReadContext = {}
	): Promise<Data> {
		if (isGribIndexUrl(omUrl)) {
			// GRIB stores precipitation as a rate, so the per-step sums the
			// `.om` files hold, and the time step dividing them, do not apply
			const gribReader = await this.loadGribReader();
			return gribReader.readVariable(
				omUrl,
				variable,
				ranges,
				signal,
				read.deltaTimeHours,
				read.domain,
				read.thin
			);
		}

		const accumulated = variableIsAccumulated(variable);
		if (accumulated && read.deltaTimeHours === undefined) {
			throw new Error(
				`${variable} is shown per hour, which needs the length of the file's time step, but the caller did not pass it (deltaTimeHours)`
			);
		}
		const data = await this.withReader(omUrl, async (reader) => {
			const derivation = await this.resolveFileDerivation(reader, variable, read);

			if (derivation) {
				return this.readWithDerivationRule(reader, derivation, ranges, signal, read);
			} else {
				return this.readSimpleVariable(reader, variable, ranges, signal, read);
			}
		});
		return accumulated ? perHour(data, read.deltaTimeHours!) : data;
	}

	/**
	 * Prefetch data for a specific variable and range of the given .om file into
	 * the local cache. This is useful for warming up the cache for anticipated
	 * map movements or timestep changes.
	 */
	async prefetchVariable(
		omUrl: string,
		variable: string,
		ranges: DimensionRange[] | null = null,
		signal?: AbortSignal
	): Promise<void> {
		if (isGribIndexUrl(omUrl)) {
			// A GRIB message is fetched whole, so the ranges play no part
			const gribReader = await this.loadGribReader();
			return gribReader.prefetchVariable(omUrl, variable, signal);
		}
		await this.withReader(omUrl, async (reader) => {
			const derivation = await this.resolveFileDerivation(reader, variable, {}, true);
			const varsToPrefetch = derivation ? derivation.sourceVars : [variable];

			await Promise.all(
				varsToPrefetch.map(async (v) => {
					const variableReader = await reader.getChildByName(v);
					if (!variableReader) return;

					try {
						const dimensions = variableReader.getDimensions();
						const readRanges = this.getRanges(ranges, dimensions);

						// readPrefetch warms up the backend cache by requesting the necessary
						// data blocks without decoding them or copying them to a TypedArray.
						await variableReader.readPrefetch({
							prefetchConcurrency: 1000, // concurrency limiting on requests is executed via the BlockCache
							ranges: readRanges,
							signal
						});
					} finally {
						variableReader.dispose();
					}
				})
			);
		});
	}

	/**
	 * Warm the cache for the given .om file: opening the scoped reader fetches
	 * the file header/trailer and root metadata into the block cache, so a later
	 * read only pays for its data blocks. No variable data is requested.
	 */
	async warmFile(omUrl: string): Promise<void> {
		if (isGribIndexUrl(omUrl)) return (await this.loadGribReader()).warmIndex(omUrl);
		await this.withReader(omUrl, async () => {});
	}

	/** The credit of the producer of the GRIB file behind an index URL, as HTML. */
	async gribAttribution(indexUrl: string): Promise<string> {
		return (await this.loadGribReader()).attribution(indexUrl);
	}

	/** Drop all memoized backends and GRIB inventories, forcing fresh metadata requests. */
	clearBackends(): void {
		this.backendPool.clear();
		this.clearGribCache();
	}

	/**
	 * Drop the GRIB inventories and decoded fields. A reader still loading has
	 * cached nothing yet, and one that failed to load never will.
	 */
	clearGribCache(): void {
		this.gribReader?.then(
			(reader) => reader.clear(),
			() => {}
		);
	}
}

/**
 * Names of the variables at the root of the file. Their metadata sits in a
 * few blocks at the end of the file that a lookup by name walks anyway, so
 * after the first read of a file this is a pass over cached blocks.
 */
const listRootVariables = async (reader: OmFileReader): Promise<Set<string>> => {
	const names = new Set<string>();
	const count = reader.numberOfChildren();
	for (let i = 0; i < count; i++) {
		const child = await reader.getChild(i);
		if (!child) continue;
		try {
			const name = child.getName();
			if (name) names.add(name);
		} finally {
			child.dispose();
		}
	}
	return names;
};

/**
 * A per-step sum as an hourly rate. In place: every read yields fresh arrays.
 * The quantum is divided with the values. Over a step longer than an hour it
 * shrinks, and the scale factor grows by it. Over a shorter step it grows, and
 * the scale factor stays: half the quantum is what the colour thresholds are
 * offset by, and half of 0.4 mm/h at a 15 minute step would put a dry cell
 * in the band of 0.2 mm/h. The lowest breakpoints of a scale sit just above
 * half the stored quantum, so that offset keeps a dry cell below them.
 */
const perHour = (data: Data, deltaTimeHours: number): Data => {
	const values = data.values;
	if (values && deltaTimeHours !== 1) {
		for (let i = 0; i < values.length; i++) values[i] /= deltaTimeHours;
	}
	if (data.scaleFactor !== undefined) data.scaleFactor *= Math.max(1, deltaTimeHours);
	return data;
};

/**
 * `runs` within `range`, widened to whole chunks of the last dimension and
 * joined where they then touch: a chunk is decoded as a whole anyway.
 */
/** Values a decode may take in one go: about three milliseconds' worth. */
const DECODE_BAND_VALUES = 1 << 20;

/**
 * The bands a read of `ranges` is decoded in, or undefined for one small
 * enough to decode at once. They cut the first dimension that has more than
 * one entry, so each is a stretch of the output on its own, and they end on
 * chunk borders: a chunk shared by two bands would be decoded twice.
 */
export const decodeBands = (
	ranges: DimensionRange[],
	chunks: number[],
	maxValues = DECODE_BAND_VALUES
): { dimension: number; extent: number; ranges: DimensionRange[] } | undefined => {
	const lengths = ranges.map((range) => range.end - range.start);
	const size = lengths.reduce((count, length) => count * length, 1);
	const dimension = lengths.findIndex((length) => length > 1);
	if (dimension < 0 || size <= maxValues) return undefined;

	const { start, end } = ranges[dimension];
	const chunk = Math.max(1, chunks[dimension] ?? 1);
	const perEntry = size / lengths[dimension];
	// Whole chunks, as many as fit the limit, and at least one
	const step = Math.max(1, Math.floor(maxValues / perEntry / chunk)) * chunk;
	const bands: DimensionRange[] = [];
	for (let from = start; from < end;) {
		// Chunk borders count from the start of the file's dimension
		const to = Math.min(end, Math.floor(from / chunk) * chunk + step);
		bands.push({ start: from, end: to });
		from = to;
	}
	return bands.length > 1 ? { dimension, extent: lengths[dimension], ranges: bands } : undefined;
};

/**
 * Resolves in a task of its own, after the page had the chance to draw. A
 * message rather than a timer: timers are held back in a background tab and
 * clamped when they follow each other.
 */
const nextTask = (): Promise<void> =>
	new Promise((resolve) => {
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = () => {
			port1.close();
			resolve();
		};
		port2.postMessage(null);
	});

const chunkRuns = (
	runs: DimensionRange[],
	range: DimensionRange,
	chunkDimensions: number[]
): DimensionRange[] => {
	const chunk = chunkDimensions[chunkDimensions.length - 1] || 1;
	const pieces: DimensionRange[] = [];
	for (const run of [...runs].sort((a, b) => a.start - b.start)) {
		const start = Math.max(range.start, Math.floor(run.start / chunk) * chunk);
		const end = Math.min(range.end, Math.ceil(run.end / chunk) * chunk);
		if (end <= start) continue;
		const previous = pieces[pieces.length - 1];
		if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
		else pieces.push({ start, end });
	}
	return pieces;
};
