/**
 * Reads variables from GRIB2 files that come with an index of their messages:
 * an NCEP `.idx` inventory, like NOAA's GFS archive on S3, or an ECMWF
 * `.index` file, like its open data. The index names every message with its
 * byte offset, so a variable costs one small index fetch and one range
 * request for its message; nothing else of the multi-hundred-megabyte file is
 * downloaded. The message is decoded in full (GRIB packs the whole grid as
 * one unit), cached, and the requested range is cut from it.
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

import { decodeGrib2, toSouthWestOrigin } from './grib2-decoder';
import { type GribIndexRecord, gribRecordRange } from './grib-index';
import { type GribProduct, type GribVariable, gribProductOf } from './grib-product';

import type { Data, DimensionRange, Domain } from '../types';

export interface GribReaderConfig {
	useSAB: boolean;
	retries: number;
	derivationRules: VariableDerivationRule[];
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
/** Decoded fields kept, by size: a 0.25° field is 4 MB, a surface flux field 19 MB. */
const FIELD_CACHE_BYTES = 96 * 1024 * 1024;

export class GribFileReader {
	private readonly indexes = new Map<string, Promise<FileRecord[]>>();
	private readonly fields = new Map<string, FieldEntry>();
	private fieldBytes = 0;

	constructor(private readonly config: GribReaderConfig) {}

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
	 * stretched corner of the field without any sign of an error.
	 */
	async readVariable(
		indexUrl: string,
		variable: string,
		ranges: DimensionRange[] | null,
		signal?: AbortSignal,
		deltaTimeHours?: number,
		domain?: Domain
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
		const sliced = fields.map((field) => sliceField(field, ranges, this.config.useSAB));
		if (derivation) {
			return applyDerivation(derivation, sliced, fields[0].scaleFactor, this.config.useSAB);
		}
		return { values: sliced[0], directions: undefined, scaleFactor: fields[0].scaleFactor };
	}

	/** Fetch and decode the messages a read of `variable` needs, into the field cache. */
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
		await Promise.all(names.map((name) => this.readField(source, name, signal)));
	}

	/** The credit of the data behind an index URL, as HTML for a map's attribution. */
	attribution(indexUrl: string): string {
		return productOf(indexUrl).attribution;
	}

	/** Fetch the inventory, so a later read only pays for its message. */
	async warmIndex(indexUrl: string): Promise<void> {
		await this.index(indexUrl);
	}

	/** Drop every cached inventory and decoded field. */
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

	/**
	 * The decoded message of `variable`, shared between concurrent readers and
	 * cached afterwards. The download is abandoned once every reader waiting
	 * for it has aborted.
	 */
	private readField(source: GribSource, variable: string, signal?: AbortSignal) {
		signal?.throwIfAborted();
		const spec = source.product.variable(variable);
		if (!spec) {
			throw new Error(`Variable ${variable} has no ${source.product.name} GRIB record`);
		}
		const record = source.product.findRecord(source.records, spec);
		if (!record) {
			throw new Error(`Variable: ${variable} not found`);
		}

		const key = `${record.fileUrl}#${record.offset}`;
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

	private async subscribe(
		key: string,
		entry: FieldEntry,
		signal?: AbortSignal
	): Promise<DecodedField> {
		entry.subscribers += 1;
		const onAbort = () => {
			entry.subscribers -= 1;
			if (entry.subscribers <= 0 && !entry.settled) {
				entry.controller.abort();
				if (this.fields.get(key) === entry) this.fields.delete(key);
			}
		};
		signal?.addEventListener('abort', onAbort, { once: true });
		try {
			return await entry.promise;
		} finally {
			// An aborted signal already ran `onAbort`
			if (!signal?.aborted) {
				signal?.removeEventListener('abort', onAbort);
				entry.subscribers -= 1;
			}
		}
	}

	/** Drops the least recently used settled fields until the cache fits, keeping `keep`. */
	private evictFields(keep: string): void {
		for (const [key, entry] of this.fields) {
			if (this.fieldBytes <= FIELD_CACHE_BYTES) break;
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
		const response = await this.fetchWithRetries(record.fileUrl, gribRecordRange(record), signal);
		// Any other success is the whole file, from a server or proxy that
		// ignores the Range header: several hundred megabytes for one field,
		// so the download is dropped before its body is read
		if (response.status !== 206) {
			void response.body?.cancel().catch(() => {});
			throw new Error(
				`${record.fileUrl} was not served as a byte range (HTTP ${response.status}): an indexed GRIB file needs a server that honours Range requests`
			);
		}
		const bytes = new Uint8Array(await response.arrayBuffer());

		const field = decodeGrib2(bytes);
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

	/** `fetch` retried on network errors and server errors, never on a client error or abort. */
	private async fetchWithRetries(
		url: string,
		range?: string,
		signal?: AbortSignal
	): Promise<Response> {
		for (let attempt = 0; ; attempt++) {
			const last = attempt >= this.config.retries;
			let response: Response;
			try {
				response = await fetch(url, {
					headers: range ? { Range: range } : undefined,
					signal
				});
			} catch (error) {
				if (signal?.aborted || last) throw error;
				continue;
			}
			if (response.ok) return response;
			// Outside the `try`: a client error thrown inside it would be caught
			// as a network error and retried
			if (response.status < 500 || last) {
				throw new Error(`Failed to fetch ${url}: ${response.status}`);
			}
		}
	}
}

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
