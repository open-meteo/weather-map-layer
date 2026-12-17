export { omProtocol } from './om-protocol';
export {
	sunProtocol,
	DEFAULT_SUN_SHADOW_OPACITY,
	DEFAULT_SUN_SHADOW_GRADIENT,
	DEFAULT_SUN_SHADOW_COLOR
} from './sun-protocol';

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
export { solarPosition, sunElevationSine } from './utils/sun';

// Classes

export { GridFactory } from './grids/index';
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
	SeamlessLayer,
	SunShadowOptions
} from './types';

export type { DerivationContext, VariableDerivationRule } from './derivation-rules';
export type { ReadContext, WeatherMapLayerFileReader } from './om-file-reader';
export type { BlockCache } from '@openmeteo/file-reader';
