export { omProtocol } from './om-protocol';

// Functions

export { isSeamlessDomain, getConcreteDomainValue, selectSeamlessLayers } from './domain-helpers';
export {
	getValueFromLatLong,
	getCellFromLatLong,
	clearBlockCache,
	getDataState,
	clearBackends,
	getRanges,
	getProtocolInstance
} from './om-protocol-state';
export { updateCurrentBounds } from './utils/bounds';
export { createClippingTester } from './utils/clipping';
export { domainStep, closestModelRun } from './utils/model-runs';
export { deltaTimeHoursAt } from './utils/parse-url';
export {
	defaultDerivationRules,
	variableAvailable,
	variableHasDirections,
	variableIsAccumulated,
	variableSupportsBarbs,
	variableUsesDeltaTime
} from './derivation-rules';
export { getCachedResolvedClipping } from './utils/parse-request';
export { getColor, getColorScale } from './utils/styling';
export { isGribIndexUrl } from './grib/grib-file-reader';
export { parseGribIndex } from './grib/grib-index';
export { gfsGribVariable, gfsStoredVariables } from './grib/gfs';
export { ecmwfGribVariable, ecmwfStoredVariables, parseEcmwfIndex } from './grib/ecmwf';

// Classes

export { GridFactory } from './grids/index';
export { onGridLoadProgress } from './grids/latband/geometry';
// The block caches for `fileReaderConfig.cache`. Re-exported because the file
// reader is bundled into this module: importing them from
// `@openmeteo/file-reader` directly would give a consumer a second copy of it.
export { BrowserBlockCache, LruBlockCache } from '@openmeteo/file-reader';

// Objects / Constants

export { currentBounds } from './utils/bounds';
export { defaultOmProtocolSettings } from './om-protocol';
export { domainOptions, domainGroups } from './domains';
export { getDomainBoundary } from './domain-footprints';
export { variableOptions, levelGroupVariables } from './utils/variables';
export {
	VARIABLE_PREFIX,
	LEVEL_PREFIX,
	LEVEL_REGEX,
	LEVEL_UNIT_REGEX,
	VALID_ARROW_STYLES,
	DEFAULT_ARROW_STYLE,
	TILE_PX,
	ARROW_LATTICE,
	BARB_LATTICE
} from './utils/constants';

// Adapters

export { addCesiumProtocolSupport } from './adapters/cesium';
export { addLeafletProtocolSupport } from './adapters/leaflet';
export { addMapboxProtocolSupport } from './adapters/mapbox';
export { addOpenLayersProtocolSupport } from './adapters/openlayers';

// Types

export type { ActiveSeamlessLayer, SeamlessLayerFilter } from './domain-helpers';
export type { GridLoadProgress } from './grids/latband/geometry';
export type {
	ArrowStyle,
	Bounds,
	ClippingOptions,
	Data,
	Domain,
	DomainMetaDataJson,
	GeoJson,
	GeoJsonFeature,
	GeoJsonGeometry,
	GeoJsonPosition,
	InterpolationMethod,
	OmProtocolSettings,
	OmUrlState,
	RenderableColorScale,
	SeamlessDomain,
	SeamlessLayer
} from './types';

export type { DerivationContext, VariableDerivationRule } from './derivation-rules';
export type { ReadContext, WeatherMapLayerFileReader } from './om-file-reader';
export type { GribIndexRecord, GribStepKind } from './grib/grib-index';
export type { GfsGribVariable } from './grib/gfs';
export type { GribVariable } from './grib/grib-product';
export type { BlockCache } from '@openmeteo/file-reader';
