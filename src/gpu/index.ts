/**
 * Entry point of the experimental GPU custom layer, published as
 * `@openmeteo/weather-map-layer/gpu`. It is kept out of the main entry so
 * hosts that only use the tile protocol do not download the shaders and the
 * renderer, and so the import path itself says the API may still change.
 * See README.md next to this file.
 */
export { WeatherGpuLayer } from './layer';
export type { WeatherGpuLayerOptions } from './layer';
export { detectGpuSupport } from './support';
export type { GpuSupport } from './support';
export type { GpuArrowConfig } from './arrows';
export type { GpuParticleConfig } from './particles';
export type { GpuContourStyle } from './renderer';

export { getStateValues } from '../om-protocol-state';
