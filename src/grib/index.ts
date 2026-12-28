/**
 * Entry point of the helpers around indexed GRIB2 files, published as
 * `@openmeteo/weather-map-layer/grib`: what an index holds and which record a
 * variable is read from, for a host that offers a file's variables. Reading
 * needs none of it: the om protocol loads the GRIB reader by itself with the
 * first index URL. Kept out of the main entry so a page showing `.om` files
 * only does not download the variable tables.
 */
export { parseGribIndex } from './grib-index';
export { gfsGribVariable, gfsStoredVariables } from './gfs';
export { ecmwfGribVariable, ecmwfStoredVariables, parseEcmwfIndex } from './ecmwf';

export type { GribIndexRecord, GribStepKind } from './grib-index';
export type { GfsGribVariable } from './gfs';
export type { GribVariable } from './grib-product';
