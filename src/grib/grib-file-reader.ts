/**
 * Reads variables from GRIB2 files that come with an index of their messages:
 * an NCEP `.idx` inventory, like NOAA's GFS archive on S3, or an ECMWF
 * `.index` file, like its open data. The index names every message with its
 * byte offset, so a variable costs one small index fetch and one range
 * request for its message; nothing else of the multi-hundred-megabyte file is
 * downloaded. The message is decoded in full (GRIB packs the whole grid as
 * one unit), cached, and the requested range is cut from it.
 *
 * The bytes of a message go through the block cache the `.om` reads use, in
 * blocks of its size: where that cache is persistent they survive a reload,
 * count towards the one budget, and are cleared with it. A message is a file
 * of its own to that cache, so its blocks need neither the size of the GRIB
 * file nor a request for it.
 *
 * The URL is that of the index file; its suffix tells which product it
 * belongs to, and the product where the GRIB file is.
 */
import {
	type VariableDerivationRule,
	applyDerivation,
	resolveDerivation,
	variableAvailable
} from '../derivation-rules';
import {
	type BlockCache,
	BlockCacheBackend,
	type OmFileReaderBackend
} from '@openmeteo/file-reader';

import { decodeGrib2, toSouthWestOrigin } from './grib2-decoder';
import type { GribIndexRecord } from './grib-index';
import { type GribProduct, type GribVariable, gribProductOf } from './grib-product';

import type { Data, DimensionRange, Domain } from '../types';

export interface GribReaderConfig {
	useSAB: boolean;
	retries: number;
	derivationRules: VariableDerivationRule[];
	/** The block cache of the `.om` reads, which the bytes of the messages share. */
	cache: BlockCache<string> | BlockCache<bigint>;
	/** Bytes of decoded fields kept for repeat reads. @default 64 MB */
	fieldCacheBytes?: number;
}

const productOf = (indexUrl: string): GribProduct => {
	const product = gribProductOf(indexUrl);
	if (!product) throw new Error(`Not a GRIB index URL: ${indexUrl}`);
	return product;
};

/** An index record together with the GRIB file it points into. */
interface FileRecord extends GribIndexRecord {
	fileUrl: string;
}

/** The records a read can draw on, and the variable names they serve. */
interface GribSource {
	product: GribProduct;
	records: FileRecord[];
	stored: ReadonlySet<string>;
}

/** One decoded message in this library's grid layout, converted to Open-Meteo's unit. */
interface DecodedField {
	values: Float32Array;
	nx: number;
	ny: number;
	scaleFactor: number;
}

interface FieldEntry {
	promise: Promise<DecodedField>;
	controller: AbortController;
	subscribers: number;
	settled: boolean;
	bytes: number;
}

/** Inventories kept: a few runs' worth of time steps, at some 40 kB each. */
const INDEX_CACHE_MAX = 64;
/**
 * Decoded fields kept, by size: a 0.25° field is 4 MB, a surface flux field
 * 19 MB. Only what repeat reads of the fields on screen need (other
 * viewports, derived variables): a field that left this cache is decoded
 * again from the block cache, without a request.
 */
const FIELD_CACHE_BYTES = 64 * 1024 * 1024;
/** Wait before the first retry, doubled for each further one, as the `.om` reads do. */
const RETRY_DELAY_MS = 500;
const RETRY_DELAY_MAX_MS = 5000;

/** Resolves after `ms`, or rejects as soon as `signal` aborts. */
const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
	new Promise((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal!.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
	});

/** FNV-1a over 64 bits: the key of a string in a block cache keyed by numbers. */
const hash64 = (text: string): bigint => {
	let hash = 0xcbf29ce484222325n;
	for (const byte of new TextEncoder().encode(text)) {
		hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
	}
	return hash;
};

/** The first bytes of a GRIB2 message, which end with its total length. */
const GRIB_HEADER_BYTES = 16;
/**
 * Longer than any message: a length beyond it comes from corrupt bytes, and
 * would be walked block by block before the server gets to refuse it.
 */
const MAX_MESSAGE_BYTES = 2 ** 30;

export class GribFileReader {
	private readonly indexes = new Map<string, Promise<FileRecord[]>>();
	private readonly fields = new Map<string, FieldEntry>();
	private fieldBytes = 0;
	private readonly fieldCacheBytes: number;

	constructor(private readonly config: GribReaderConfig) {
		this.fieldCacheBytes = config.fieldCacheBytes ?? FIELD_CACHE_BYTES;
	}

	/**
	 * Read `variable` for `ranges` of the grid (all of it when null) from the
	 * GRIB file indexed by `indexUrl`, through the derivation rules where one
	 * claims the variable. Precipitation and showers are read from rates, so
	 * they are per hour without a time step, and `deltaTimeHours` is only
	 * handed to rules asking for it.
	 *
	 * `domain` is the one the caller places the values with. Nothing in an
	 * index URL ties it to the file, so a field of another size than its grid
	 * is rejected: cut to the ranges of the wrong grid, it would be drawn as a
	 * stretched corner of the field without any sign of an error. `thin` as in
	 * the reader's ReadContext.
	 */
	async readVariable(
		indexUrl: string,
		variable: string,
		ranges: DimensionRange[] | null,
		signal?: AbortSignal,
		deltaTimeHours?: number,
		domain?: Domain,
		thin = (values: Float32Array): Float32Array => values
	): Promise<Data> {
		const source = await this.openSource(indexUrl, variable, signal);
		const derivation = resolveDerivation(
			this.config.derivationRules,
			variable,
			source.stored,
			deltaTimeHours,
			false,
			domain
		);
		const names = derivation ? derivation.sourceVars : [variable];
		const fields = await Promise.all(names.map((name) => this.readField(source, name, signal)));
		if (domain) {
			const { nx, ny } = domain.grid;
			const other = fields.find((field) => field.nx !== nx || field.ny !== ny);
			if (other) {
				throw new Error(
					`The GRIB file holds a ${other.nx}x${other.ny} grid, the domain ${domain.value} a ${nx}x${ny} one`
				);
			}
		}
		// Rules work per cell, so they run on the requested range only
		const sliced = fields.map((field) => thin(sliceField(field, ranges, this.config.useSAB)));
		if (derivation) {
			return applyDerivation(derivation, sliced, fields[0].scaleFactor, this.config.useSAB);
		}
		return { values: sliced[0], directions: undefined, scaleFactor: fields[0].scaleFactor };
	}

	/**
	 * Download the messages a read of `variable` needs into the block cache.
	 * Nothing is decoded: a prefetch runs over many time steps, whose fields
	 * would only push each other out of the field cache.
	 */
	async prefetchVariable(indexUrl: string, variable: string, signal?: AbortSignal): Promise<void> {
		const source = await this.openSource(indexUrl, variable, signal);
		const derivation = resolveDerivation(
			this.config.derivationRules,
			variable,
			source.stored,
			undefined,
			true
		);
		const names = derivation ? derivation.sourceVars : [variable];
		await Promise.all(
			names.map(async (name) => {
				const { record } = this.findRecord(source, name);
				await this.messageBytes(record, signal);
			})
		);
	}

	/** The credit of the data behind an index URL, as HTML for a map's attribution. */
	attribution(indexUrl: string): string {
		return productOf(indexUrl).attribution;
	}

	/** Fetch the inventory, so a later read only pays for its message. */
	async warmIndex(indexUrl: string): Promise<void> {
		await this.index(indexUrl);
	}

	/** Drop every cached inventory and decoded field. The block cache is the caller's to clear. */
	clear(): void {
		this.indexes.clear();
		this.fields.clear();
		this.fieldBytes = 0;
	}

	/**
	 * The index behind `indexUrl`, joined with its companion files when the
	 * variable is neither stored in nor derivable from the primary one.
	 */
	private async openSource(
		indexUrl: string,
		variable: string,
		signal?: AbortSignal
	): Promise<GribSource> {
		const product = productOf(indexUrl);
		let records = await this.index(indexUrl);
		let stored = product.storedVariables(records);
		if (!variableAvailable(variable, stored, this.config.derivationRules)) {
			for (const companion of product.companionIndexUrls(indexUrl)) {
				signal?.throwIfAborted();
				try {
					records = records.concat(await this.index(companion));
				} catch {
					// A time step without the companion file has nothing more to offer
				}
			}
			stored = product.storedVariables(records);
		}
		return { product, records, stored };
	}

	private index(indexUrl: string): Promise<FileRecord[]> {
		let pending = this.indexes.get(indexUrl);
		if (!pending) {
			const product = productOf(indexUrl);
			const fileUrl = product.fileUrl(indexUrl);
			pending = this.fetchWithRetries(indexUrl)
				.then((response) => response.text())
				.then((text) => product.parseIndex(text).map((record) => ({ ...record, fileUrl })));
			// A failed fetch is not kept, so the next read retries it. Only its
			// own entry: by then the URL may hold a newer fetch.
			pending.catch(() => {
				if (this.indexes.get(indexUrl) === pending) this.indexes.delete(indexUrl);
			});
			this.indexes.set(indexUrl, pending);
			if (this.indexes.size > INDEX_CACHE_MAX) {
				this.indexes.delete(this.indexes.keys().next().value!);
			}
		}
		return pending;
	}

	/** The record `variable` is read from, with its unit conversion. */
	private findRecord(
		source: GribSource,
		variable: string
	): { record: FileRecord; spec: GribVariable } {
		const spec = source.product.variable(variable);
		if (!spec) {
			throw new Error(`Variable ${variable} has no ${source.product.name} GRIB record`);
		}
		const record = source.product.findRecord(source.records, spec);
		if (!record) {
			throw new Error(`Variable: ${variable} not found`);
		}
		// Several fields in one message (NCEP lists them as 12.1, 12.2 at the
		// same offset) cannot be told apart by a byte range: the decoder would
		// return the last of them for each
		const shared = source.records.some(
			(other) =>
				other !== record && other.fileUrl === record.fileUrl && other.offset === record.offset
		);
		if (shared) {
			throw new Error(
				`Variable ${variable} shares its GRIB message with other fields, which is not supported`
			);
		}
		return { record, spec };
	}

	/**
	 * The decoded message of `variable`, shared between concurrent readers and
	 * cached afterwards. The download is abandoned once every reader waiting
	 * for it has aborted. Async, so that a variable without a record rejects
	 * like a failed download does: thrown while the fields of a derived
	 * variable are gathered, it would leave the reads already started without
	 * anyone to take their rejection.
	 */
	private async readField(
		source: GribSource,
		variable: string,
		signal?: AbortSignal
	): Promise<DecodedField> {
		signal?.throwIfAborted();
		const { record, spec } = this.findRecord(source, variable);

		const key = messageKey(record);
		let entry = this.fields.get(key);
		if (entry) {
			// Re-insert to keep insertion order as LRU order
			this.fields.delete(key);
			this.fields.set(key, entry);
		} else {
			const controller = new AbortController();
			const created: FieldEntry = {
				promise: this.loadField(record, spec, controller.signal),
				controller,
				subscribers: 0,
				settled: false,
				bytes: 0
			};
			entry = created;
			this.fields.set(key, created);
			created.promise.then(
				(field) => {
					created.settled = true;
					// An entry `clear` dropped while it loaded is not cached, and
					// counting its bytes would shrink the budget for good
					if (this.fields.get(key) !== created) return;
					created.bytes = field.values.byteLength;
					this.fieldBytes += created.bytes;
					this.evictFields(key);
				},
				() => {
					created.settled = true;
					if (this.fields.get(key) === created) this.fields.delete(key);
				}
			);
		}
		return this.subscribe(key, entry, signal);
	}

	/**
	 * A reader's share in a field that loads or is cached. Its own abort ends
	 * its wait at once, while the load carries on for the readers that stay.
	 */
	private subscribe(key: string, entry: FieldEntry, signal?: AbortSignal): Promise<DecodedField> {
		entry.subscribers += 1;
		return new Promise((resolve, reject) => {
			const onAbort = () => {
				entry.subscribers -= 1;
				if (entry.subscribers <= 0 && !entry.settled) {
					entry.controller.abort();
					if (this.fields.get(key) === entry) this.fields.delete(key);
				}
				reject(signal!.reason);
			};
			signal?.addEventListener('abort', onAbort, { once: true });
			// An aborted signal already ran `onAbort`
			const settle = (pass: () => void) => {
				if (signal?.aborted) return;
				signal?.removeEventListener('abort', onAbort);
				entry.subscribers -= 1;
				pass();
			};
			entry.promise.then(
				(field) => settle(() => resolve(field)),
				(error) => settle(() => reject(error))
			);
		});
	}

	/** Drops the least recently used settled fields until the cache fits, keeping `keep`. */
	private evictFields(keep: string): void {
		for (const [key, entry] of this.fields) {
			if (this.fieldBytes <= this.fieldCacheBytes) break;
			if (key === keep || !entry.settled) continue;
			this.fields.delete(key);
			this.fieldBytes -= entry.bytes;
		}
	}

	private async loadField(
		record: FileRecord,
		spec: GribVariable,
		signal: AbortSignal
	): Promise<DecodedField> {
		const field = decodeGrib2(await this.messageBytes(record, signal));
		const values = toSouthWestOrigin(field);
		const multiply = spec.multiply ?? 1;
		const add = spec.add ?? 0;
		if (multiply !== 1 || add !== 0) {
			for (let i = 0; i < values.length; i++) values[i] = values[i] * multiply + add;
		}
		return {
			values,
			nx: field.ni,
			ny: field.nj,
			// The packing's step, in the converted unit
			scaleFactor: 1 / (field.quantum * Math.abs(multiply))
		};
	}

	/**
	 * The bytes of a record's message, block by block through the block cache.
	 * Blocks the cache lacks are fetched in one range request where they lie
	 * next to each other, so a message nobody has read yet still costs one.
	 */
	private async messageBytes(record: FileRecord, signal?: AbortSignal): Promise<Uint8Array> {
		const { cache } = this.config;
		const key = messageKey(record);
		const length =
			record.end !== undefined
				? record.end - record.offset + 1
				: await this.messageLength(record, key, signal);
		if (!(length >= GRIB_HEADER_BYTES && length <= MAX_MESSAGE_BYTES)) {
			throw new Error(
				`${record.fileUrl} has no GRIB message of ${length} bytes at byte ${record.offset}`
			);
		}
		const source: OmFileReaderBackend = {
			count: () => Promise.resolve(length),
			getBytes: (offset, size, fetchSignal) =>
				this.fetchRange(record.fileUrl, record.offset + offset, size, fetchSignal),
			close: () => Promise.resolve()
		};
		const blocks =
			cache.keyKind === 'string'
				? BlockCacheBackend.withStringKeys(source, cache as BlockCache<string>, key, length)
				: BlockCacheBackend.withBigIntKeys(
						source,
						cache as BlockCache<bigint>,
						hash64(key),
						length
					);
		// The last argument lets the missing blocks of the whole message share a request
		return blocks.getBytes(0, length, signal, length);
	}

	/**
	 * The length of the last message of a file, which its index does not give:
	 * it is in the message's own first bytes. They are kept in the block cache
	 * as well, so the message is known again after a reload without a request.
	 */
	private async messageLength(
		record: FileRecord,
		key: string,
		signal?: AbortSignal
	): Promise<number> {
		const { cache } = this.config;
		const fetchHeader = (fetchSignal: AbortSignal) =>
			this.fetchRange(record.fileUrl, record.offset, GRIB_HEADER_BYTES, fetchSignal);
		const headerKey = `${key}/length`;
		const header =
			cache.keyKind === 'string'
				? await (cache as BlockCache<string>).get(headerKey, fetchHeader, undefined, signal)
				: await (cache as BlockCache<bigint>).get(
						hash64(headerKey),
						fetchHeader,
						undefined,
						signal
					);
		const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
		// "GRIB"
		if (view.getUint32(0) !== 0x47524942) {
			throw new Error(`${record.fileUrl} holds no GRIB message at byte ${record.offset}`);
		}
		return Number(view.getBigUint64(8));
	}

	/** `size` bytes of a file from `offset` on, in one range request. */
	private async fetchRange(
		url: string,
		offset: number,
		size: number,
		signal?: AbortSignal
	): Promise<Uint8Array> {
		const response = await this.fetchWithRetries(
			url,
			`bytes=${offset}-${offset + size - 1}`,
			signal
		);
		// Any other success is the whole file, from a server or proxy that
		// ignores the Range header: several hundred megabytes for one field,
		// so the download is dropped before its body is read
		if (response.status !== 206) {
			void response.body?.cancel().catch(() => {});
			throw new Error(
				`${url} was not served as a byte range (HTTP ${response.status}): an indexed GRIB file needs a server that honours Range requests`
			);
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		// What is returned here is kept by the block cache under this range
		if (bytes.length !== size) {
			throw new Error(`${url} answered ${bytes.length} bytes of a range of ${size}`);
		}
		return bytes;
	}

	/**
	 * `fetch` retried on network errors and server errors, never on a client
	 * error or abort, after a pause that doubles with every attempt.
	 */
	private async fetchWithRetries(
		url: string,
		range?: string,
		signal?: AbortSignal
	): Promise<Response> {
		for (let attempt = 0; ; attempt++) {
			const last = attempt >= this.config.retries;
			let response: Response | undefined;
			try {
				response = await fetch(url, {
					headers: range ? { Range: range } : undefined,
					signal
				});
			} catch (error) {
				if (signal?.aborted || last) throw error;
			}
			if (response?.ok) return response;
			// Outside the `try`: a client error thrown inside it would be caught
			// as a network error and retried
			if (response && (response.status < 500 || last)) {
				throw new Error(`Failed to fetch ${url}: ${response.status}`);
			}
			await sleep(Math.min(RETRY_DELAY_MS * 2 ** attempt, RETRY_DELAY_MAX_MS), signal);
		}
	}
}

/** What tells a message from every other one: its file and where it starts in it. */
const messageKey = (record: FileRecord): string => `${record.fileUrl}#${record.offset}`;

/** The values of `ranges` (rows, then columns) of a field, in a fresh array. */
const sliceField = (
	field: DecodedField,
	ranges: DimensionRange[] | null,
	useSAB: boolean
): Float32Array => {
	const [rows, columns] = ranges ?? [
		{ start: 0, end: field.ny },
		{ start: 0, end: field.nx }
	];
	if (rows.end > field.ny || columns.end > field.nx || rows.start < 0 || columns.start < 0) {
		throw new Error(
			`Requested range exceeds the ${field.nx}x${field.ny} GRIB grid: the domain's grid does not match the file`
		);
	}
	const width = columns.end - columns.start;
	const height = rows.end - rows.start;
	const byteLength = width * height * 4;
	const out = new Float32Array(
		useSAB ? new SharedArrayBuffer(byteLength) : new ArrayBuffer(byteLength)
	);
	for (let row = 0; row < height; row++) {
		const start = (rows.start + row) * field.nx + columns.start;
		out.set(field.values.subarray(start, start + width), row * width);
	}
	return out;
};
