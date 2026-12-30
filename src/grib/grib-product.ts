/**
 * What the indexed-GRIB reader needs to know about one family of files: how
 * an index URL leads to its GRIB file, how the index lists the messages, and
 * which message holds an Open-Meteo variable. The suffix of the index URL
 * tells the families apart.
 */
import { ecmwfProduct } from './ecmwf';
import { gfsProduct } from './gfs';
import type { GribIndexRecord } from './grib-index';

/** The record a variable is read from, and how its unit becomes Open-Meteo's. */
export interface GribVariable {
	/** Parameter name in the index, e.g. `TMP` or `2t`. */
	name: string;
	/** Level description in the index, e.g. `2 m above ground` or `pl 850`. */
	level: string;
	/** Unit conversion `value * multiply + add`, applied after decoding. */
	multiply?: number;
	add?: number;
}

export interface GribProduct {
	/** The producer, for error messages. */
	name: string;
	/** Credit of the producer's data, as HTML for a map's attribution. */
	attribution: string;
	/** The GRIB file an index URL belongs to. */
	fileUrl(indexUrl: string): string;
	parseIndex(text: string): GribIndexRecord[];
	/** The record an Open-Meteo variable is read from, or undefined for one the product has no record for. */
	variable(name: string): GribVariable | undefined;
	/** The record of `variable` among those of an index, or undefined when it has none. */
	findRecord<Record extends GribIndexRecord>(
		records: Record[],
		variable: GribVariable
	): Record | undefined;
	/** The Open-Meteo variable names an index has records for. */
	storedVariables(records: GribIndexRecord[]): Set<string>;
	/** Index files holding further records of the same time step. */
	companionIndexUrls(indexUrl: string): string[];
}

// `isGribIndexUrl` of the file reader has to pass every suffix listed here
const PRODUCTS: [indexSuffix: string, product: GribProduct][] = [
	['.idx', gfsProduct],
	['.index', ecmwfProduct]
];

/** The product a GRIB index URL belongs to, or undefined for any other URL. */
export const gribProductOf = (url: string): GribProduct | undefined =>
	PRODUCTS.find(([suffix]) => url.endsWith(suffix))?.[1];
