# Open-Meteo Weather Map Layer

[![codecov](https://codecov.io/gh/open-meteo/weather-map-layer/graph/badge.svg?token=E2WYHGJJHP)](https://codecov.io/gh/open-meteo/weather-map-layer)
[![Linting & Tests](https://github.com/open-meteo/weather-map-layer/actions/workflows/ci.yml/badge.svg)](https://github.com/open-meteo/weather-map-layer/actions/workflows/ci.yml)
[![GitHub license](https://img.shields.io/github/license/open-meteo/weather-map-layer)](https://github.com/open-meteo/weather-map-layer/blob/main/LICENSE)
[![npm version](https://img.shields.io/npm/v/@openmeteo/weather-map-layer?label=@openmeteo/weather-map-layer)](https://www.npmjs.com/package/@openmeteo/weather-map-layer)

> **⚠️ Notice**
> This package is still under construction and is not yet fully production-ready.
> API changes may occur and some features might be incomplete.

## Overview

This repository serves as a demonstration of the **Open-Meteo File Protocol** (`om://`) with Mapbox / MapLibre GL JS. The `om://` scheme is a custom [MapLibre protocol](https://maplibre.org/maplibre-gl-js/docs/API/functions/addProtocol/) registered via `addProtocol`. The `.om` files are hosted on an S3 bucket and can be accessed directly through the protocol handler.

The core weather data generation and API is hosted in the [open-meteo/open-meteo](https://github.com/open-meteo/open-meteo) repository.

An interactive demo is available at [maps.open-meteo.com](https://maps.open-meteo.com/).

## Installation

### Node

```bash
npm install @openmeteo/weather-map-layer
```

```ts
// ...
import { omProtocol } from '@openmeteo/weather-map-layer';

// Standard MapLibre GL JS setup
// ...

maplibregl.addProtocol('om', omProtocol);

const omUrl = `https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json?variable=temperature_2m`;

map.on('load', () => {
	map.addSource('omFileSource', {
		url: 'om://' + omUrl,
		type: 'raster'
	});

	map.addLayer({
		id: 'omFileLayer',
		type: 'raster',
		source: 'omFileSource',
		paint: {
			'raster-opacity': 0.75
		}
	});
});
```

Two files ship next to the module and are referenced with `new URL(..., import.meta.url)`: the tile render worker (`dist/worker.js`) and the file reader's WebAssembly binary (`dist/om_file_format.wasm`). Bundlers that understand that pattern (Vite, webpack 5, Rollup, Parcel) copy them into their output as assets without configuration. The worker starts with the protocol; the binary is fetched on the first data read, not at import time.

### HTML / UNPKG

The package ships as an ES module only, so load it from a `<script type="module">`. The render worker and the `.wasm` binary are fetched from the same directory; the worker is started through a same-origin blob when the module comes from another origin, as a worker script itself must be same-origin. For a standalone example, see `examples/temperature.html`.

<!-- prettier-ignore -->
```html
<script type="module">
	import * as maplibregl from 'https://unpkg.com/maplibre-gl@6.10.0/dist/maplibre-gl.mjs';
	import * as OMWeatherMapLayer from 'https://unpkg.com/@openmeteo/weather-map-layer@0.4.0/dist/index.mjs'; // x-release-please-version

	// Standard MapLibre GL JS setup
	// ...

	maplibregl.addProtocol('om', OMWeatherMapLayer.omProtocol);

	const omUrl = `https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json?variable=temperature_2m`;

	map.on('load', () => {
		map.addSource('omFileSource', {
			url: 'om://' + omUrl,
			type: 'raster'
		});

		map.addLayer({
			id: 'omFileLayer',
			type: 'raster',
			source: 'omFileSource',
			paint: {
				'raster-opacity': 0.75
			}
		});
	});
</script>
```

## Development

The examples can be served locally, providing direct access to the bundled assets and data files. To launch the development server, execute:

```bash
npm run serve
```

This command initiates a lightweight static server, enabling the interactive demos to be viewed in a browser while reflecting any code changes in real time.

## Examples

### Raster sources

The repository contains an `examples` directory with ready-to-run demos:

- `examples/temperature.html` – shows temperature data from an OM file.
- `examples/precipitation.html` – displays precipitation using a similar setup.
- `examples/wind.html` – displays wind values, for arrows overlay see [Vector sources](#vector-sources).
- `examples/combined-variables.html` – shows multiple data sources on the same map.
- `examples/partial-requests.html` – demonstrates partial / incremental data requests.
- `examples/interpolation.html` – switch the interpolation method live via the `interpolation` URL parameter.
- `examples/gfs-archive.html` – historical GFS runs read from NOAA's indexed GRIB2 archive, see [Indexed GRIB2 files](#indexed-grib2-files-noaa-gfs-archive).
- `examples/ecmwf-archive.html` – historical IFS runs read from ECMWF's open data, see [ECMWF open data](#ecmwf-open-data).

Run the examples by opening the corresponding `.html` file in a browser.

### Vector sources

For directional arrows / contouring / gridpoints, an additional source must be added, since these features use vector tiles instead of raster tiles.

```ts
...

map.on('load', () => {
	map.addSource('omFileVectorSource', {
		url: 'om://' + omUrl,
		type: 'vector'
	});

	map.addLayer({
		id: 'omFileVectorLayer',
		type: 'line',
		source: 'omFileVectorSource',
		'source-layer': 'contours',
		paint: {
			'line-color': 'black',
			'line-width': 4
		}
	});
});
```

For the vector source examples there is the `examples/vector` sub-directory with ready-to-run demos:

- `examples/vector/grid-points.html` – displays all grid points for a model, with value data on each point.
- `examples/vector/temperature-anomaly.html` – shows a seasonal forecast map with temperature anomalies.
- `examples/vector/temperature-labels.html` – displays all grid points for a model, using value data to show temperature labels.
- `examples/vector/wind-arrows.html` – displays wind map with directional arrows.

### GPU layer (experimental)

`WeatherGpuLayer` is a MapLibre custom layer that renders a weather field on the GPU instead of through tiles. It has its own entry point, `@openmeteo/weather-map-layer/gpu`, so the main bundle does not contain it, and its API may still change between minor releases. See [src/gpu/README.md](./src/gpu/README.md) and `examples/gpu/custom-layer.html`.

## Framework Adapters

The core `omProtocol` handler is designed for MapLibre GL JS, but this package also ships adapters for **Mapbox GL JS**, **Leaflet**, **OpenLayers** and **CesiumJS**. Each adapter provides `addProtocol` / `removeProtocol` plus factory methods for creating map-library-native source or layer objects. See `examples/leaflet`, `examples/openlayers`, `examples/mapbox` and `examples/cesium`.

- **Leaflet** – `addLeafletProtocolSupport(L)` gives `createTileLayer` and `createVectorTileLayer`, both plain `L.GridLayer`s. They default to `tileSize: 512, zoomOffset: -1`: the protocol renders 512 px tiles and sizes its arrow/barb lattice for them, so this reproduces the MapLibre look 1:1. Pass `tileSize: 256, zoomOffset: 0` for 256 px tiles.
- **OpenLayers** – `addOpenLayersProtocolSupport(ol)` gives `createRasterSource` (a `DataTile` source for `WebGLTile` layers) and `createVectorTileSource` (an MVT `VectorTile` source).
- **Mapbox GL JS** – `addMapboxProtocolSupport()` gives `createRasterSource`, a `type: 'custom'` raster source for `map.addSource`, and `addVectorSource(map, sourceId, url)`, which keeps a GeoJSON source in sync with the vector tiles of the viewport (Mapbox custom sources carry raster data only). Style layers select their features with a filter on the `layer` property, e.g. `['==', ['get', 'layer'], 'wind-arrows']`, instead of `source-layer`.
- **CesiumJS** – `addCesiumProtocolSupport(Cesium)` gives `createImageryProvider` and `createVectorImageryProvider`, both resolving to an `ImageryProvider` once the TileJSON is known; add them with `viewer.imageryLayers.add(Cesium.ImageryLayer.fromProviderAsync(provider))`. Cesium has no vector tile renderer, so the vector provider draws the arrows, barbs or contours onto raster tiles with a style function, like the Leaflet vector tile layer. Do not limit the data window with `updateCurrentBounds` in Cesium: it requests the root tiles and the ancestors of what it shows, which cover the whole domain anyway, plus tiles beyond the view while the camera moves, and keeps them all. A window would save nothing and leave those tiles partly empty until their level changes.

#### Cross-origin isolation

The protocol shares the decoded weather data with its render workers through `SharedArrayBuffer`, which browsers only enable on cross-origin isolated pages. Serve your page with

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

(`require-corp` is what the Open-Meteo maps app uses; every cross-origin resource then needs CORS or a `Cross-Origin-Resource-Policy` header. `credentialless` is a more lenient alternative where supported.) Without these headers the protocol still works, but every tile request has to copy the whole variable into a worker, which blocks the main thread noticeably while panning and zooming. `npm run serve` sends them (`scripts/serve-examples.js`); `crossOriginIsolated` in the console tells whether a page has them.

#### Maptiler SDK

The Maptiler SDK natively supports `addProtocol`, but unfortunately it mangles the param url, by removing the second `:`, this small snippet will fix that:

```ts
// MapTiler SDK mangles URLs like `om://https://...` into `om://https//...`
maptilersdk.addProtocol('om', (params, abortController) => {
	params.url = params.url.replace('https//', 'https://');
	return omProtocol(params, abortController, omProtocolSettings);
});
```

### Contouring

- `examples/vector/contouring/contouring-pressure.html` – shows how to use contouring with a pressure map.
- `examples/vector/contouring/contouring-on-colorscale.html` – shows how to use contouring to follow the breakpoints in the colorscale.
- `examples/vector/contouring/custom-contouring-intervals.html` – shows how to use contouring with a custom contouring interval.

### Colors

If you’re rendering tiles on a dark base‑map or simply want to experiment with alternative color schemes, the documentation includes several example pages that illustrate all the available color‑scale options:

- `examples/colorscales/darkmode.html` – demonstrates the `dark=true` URL parameter, which automatically switches to palettes fine‑tuned for dark backgrounds.
- `examples/colorscales/custom-rgba.html` – shows how to build a linear gradient from a user‑defined array of RGBA values.
- `examples/colorscales/custom-breakpoints.html` – demonstrates how to insert your own breakpoints into the scale definitions.

### Callbacks

In scenarios where post‑loading transformations of weather data is required, the protocol provides a post‑read callback. This callback is invoked immediately after the data has been parsed by `omFileReader`, allowing transformations before the data is forwarded to the rendering pipeline. A typical usage pattern is illustrated below:

```ts
const omProtocolOptions = OMWeatherMapLayer.defaultOmProtocolSettings;
omProtocolOptions.postReadCallback = (omFileReader, data, state) => {
	if (data.values) {
		data.values = data.values?.map((value) => value / 100);
	}
};

maplibregl.addProtocol('om', (params, abortController) =>
	OMWeatherMapLayer.omProtocol(params, abortController, omProtocolOptions)
);
```

An example implementation with a useful case is available in the `examples/callbacks` sub-directory.

### Derivation rules

Some variables are not stored in the `.om` files but computed while reading them: wind speed and direction come from the `u`/`v` components, wave height is paired with the wave direction, and `vapour_pressure_deficit`, `wet_bulb_temperature_2m` and `apparent_temperature` are computed from the 2 m temperature and humidity (the Magnus formula for the dew point, Stull's fit for the wet-bulb temperature and Steadman's apparent temperature, as the Open-Meteo backend computes them). Each of these is a derivation rule, matching the requested variable name and listing the variables it is read from.

What a model stores differs: `snowfall` is stored by some models and derived from `snowfall_water_equivalent` on others, wind comes as `u`/`v` components or as speed and direction, and ECMWF stores the dew point where other models store the relative humidity. A rule therefore sees the variables of the file it reads from and decides whether it applies. The stored field wins over a derived one, and a derived field needs all of its sources in the file (the first file of a run has no accumulations yet). Where not stored, the defaults derive `snowfall`, `rain`, `dew_point_2m`, `relative_humidity_2m`, `shortwave_radiation`, `direct_radiation`, `diffuse_radiation` and `wind_speed_*`/`wind_direction_*` from the components, and the humidity-derived fields take the dew point, the wind speed or the direct and diffuse radiation where a model stores those instead. The precipitation family (`precipitation`, `rain`, `showers`, `snowfall`, `snowfall_water_equivalent` and their ensemble `_mean` and `_spread`) and `runoff`, which the files store as sums over each time step, are always shown per hour (mm/h, cm/h for snowfall), stored or derived, so a series of maps reads the same across a model's hourly, 3-hourly and 6-hourly steps. That needs the length of the file's time step, which the om protocol takes from the `delta_time_hours` parameter of the om URL: the host application sets it from the run's valid times (the gap to the previous valid time; the first step takes the gap to the next one), and a Capture API URL (`latest.json`, `in-progress.json`) gets it set while resolving, from the valid times it fetches anyway.

The defaults are exported as `defaultDerivationRules`; own rules are passed through `fileReaderConfig`:

```ts
// Fresh snow from the water equivalent with a ratio that follows the
// temperature, instead of the fixed 0.7 cm per mm of the default rule.
// Listed first, this rule takes `variable=snowfall` over.
const snowfallRule = {
	pattern: /^snowfall$/,
	provides: { directions: false, barbs: false },
	scaleFactor: 'primary',
	// A model storing snowfall itself keeps it; otherwise both sources are needed
	getSourceVars: ({ variable, stored }) =>
		!stored.has(variable) && stored.has('snowfall_water_equivalent') && stored.has('temperature_2m')
			? ['snowfall_water_equivalent', 'temperature_2m']
			: null,
	process: ([waterEquivalent, temperature]) => ({
		// 1 cm per mm near freezing, up to 2 cm per mm of cold, dry snow
		values: waterEquivalent.map((mm, i) => mm * Math.min(2, Math.max(1, 1 - temperature[i] / 10))),
		directions: undefined
	})
};

const omProtocolOptions = OMWeatherMapLayer.defaultOmProtocolSettings;
omProtocolOptions.fileReaderConfig = {
	...omProtocolOptions.fileReaderConfig,
	// The first rule claiming a name wins, so own rules go in front of the defaults.
	derivationRules: [snowfallRule, ...OMWeatherMapLayer.defaultDerivationRules]
};
```

A string pattern matches anywhere in the name, which is why the rule above anchors a RegExp: a plain `'snowfall'` would also claim `snowfall_water_equivalent`. `getSourceVars` receives the requested name and the set of variables stored in the file; returning `null` passes the name on to the next matching rule, and when no rule claims it the variable is read as stored. A rule lists as many source variables as it needs: a single one to convert units, two for the `u`/`v` pairs, more to combine fields. They all have to live in the same file and share its dimensions, and `process` receives their data in the order `getSourceVars` returns, along with the same file context, which also carries the domain the om protocol resolved from the URL (`context.domain`) for per-model storage conventions such as `wave_directions_towards`. A rule producing a member of the precipitation family returns the per-step sum; the reader divides it by the step after the rule. A rule needing the step for anything else sets `usesDeltaTime` and gets it in hours as `context.deltaTimeHours`. `variableUsesDeltaTime(variable)` tells a host which variables need `delta_time_hours`, and `deltaTimeHoursAt(validTime, validTimes)` computes it from a run's valid times; a direct `readVariable` call passes it as its last argument, and a read of such a variable without it is rejected.

`provides` is declared up front because it is needed before any data is read: `directions: true` makes a variable eligible for arrows, and `barbs: true` additionally marks its values as a wind speed, since barbs encode knots. Both are also queried through `variableHasDirections(variable, rules)` and `variableSupportsBarbs(variable, rules)`, for a UI that offers arrow styles. They are answered from the first rule matching the name, before any file is open, so rules matching the same name have to agree on them.

Since the rules replace the defaults rather than extending them, leaving out `defaultDerivationRules` is how a default rule is dropped. The list is read once, when the protocol creates its shared file reader, so it has to be set before the first tile request.

- `examples/custom-derivation-rules.html` – snowfall from the water equivalent with a temperature-dependent ratio, in front of the default rule.

### Clipping

To restrict weather data to a geometric boundary, the clipping parameters can be supplied during the instantiation of the omProtocol.

```ts
const omProtocolOptions = OMWeatherMapLayer.defaultOmProtocolSettings;
omProtocolOptions.clippingOptions = {
	geojson: geojson, // optionally clip weather data to geojson
	bounds: clipBbox // optionally limit tile generation to bbox bounds, automatically generated from geojson when left blank
};
...
```

The clipping examples require `npm run serve`, as they load GeoJSON files over HTTP.

- `examples/clipping/raster/clip-switzerland.html` – Demonstrates temperature raster data clipped to the geographical contour of Switzerland.
- `examples/clipping/arrows/clip-italy.html` – Shows wind velocity raster and vector arrow fields clipped to the contour of Italy.
- `examples/clipping/contours/clip-france.html` – Illustrates temperature and isocontour overlays confined to the French boundary.
- `examples/clipping/bounds/clip-great-britain-bounds.html` – Restricts tile generation to a bounding box around Great Britain.
- `examples/clipping/oceans/clip-oceans.html` – Depicts the exclusion of oceanic regions from a global model, thereby hiding weather data on ocean surfaces.

## Capture API

> **⚠️** Using the Capture API will add 0.5-1s delay for each request, because it must first fetch a metadata JSON file to resolve the latest model run before requesting the actual `.om` tile data.

Because the use of OM files on the S3 storage is often quite ambiguous, a Capture API is added, that will automatically produce the correct file paths for you.

> **Note on endpoints:** `https://openmeteo.s3.amazonaws.com/data_spatial` is the raw AWS S3 endpoint, used throughout this README and the examples. The official maps app uses `https://data-spatial.open-meteo.com/data_spatial`, which only accepts requests with a `localhost` or `*.open-meteo.com` referer.

For each Weather Model, there will be a `latest.json` and `in-progress.json` metadata file, containing data like valid time steps, valid variables and reference times.

An example can be found [here](https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json), for `ECMWF IFS HRES`:

```
https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json
```

```json
{
	"completed": true,
	"last_modified_time": "2026-10-15T23:58:08Z",
	"reference_time": "2026-10-15T18:00:00Z",
	"valid_times": ["2026-10-15T18:00Z", "2026-10-15T19:00Z", "...+107"],
	"variables": ["boundary_layer_height", "cape", "cloud_cover", "...+32"]
}
```

### Using the Capture API

If you don't want to select a particular model run, but instead always want to use the latest available run. Instead of using the model run in the URL you replace that part with `latest.json`

For example, with the link below replace the highlighted part:

<pre><code>https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/<b style="color:#af1111">2025/06/06/1200Z/2025-06-06T1200.om</b>?variable=temperature_2m
</code></pre>

With `latest.json`:

<pre><code>https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/<b style="color:#14a62d">latest.json</b>?variable=temperature_2m
</code></pre>

If you want to show the closest current time, or a pick a different valid time than the first one, you could use:

<pre><code>https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json?<b>time_step=current_time_1H</b>&variable=temperature_2m
</code></pre>

or the 5th index of the `valid_times` array

<pre><code>https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json?<b>time_step=valid_times_5</b>&variable=temperature_2m
</code></pre>

### Time Step Modifiers

The modifier suffix on `current_time_` controls the rounding granularity when snapping to the nearest available time step. For example, `current_time_1H` rounds to the nearest hour, while `current_time_30M` rounds to the nearest 30 minutes.

| modifier | Alteration |
| -------- | ---------- |
| M        | Minutes    |
| H        | Hours      |
| d        | Days       |
| m        | Months     |

## Native ICON Grids

The DWD ICON domains (the `*_native` values) draw the model's own triangular cells instead of regridded data. The cell centres of each grid are a separate file (1–2.5 MB), with the mesh they form in a second, small one (up to half a megabyte). Both are downloaded the first time such a domain is shown and kept in the browser's Cache Storage (cache `grid-geometry`), so later page loads read them from there. The cell index and the arrays of the mesh are built from them once per page, in a worker; a grid without a mesh file (`mesh` in its grid definition) is triangulated there, which takes several times as long. Tiles, the GPU layer and point values then all interpolate on the same mesh, at full resolution: the hexagons the cell centres form, each filled as a fan around its centre. `linear` interpolates between a hexagon's centre and two neighbouring cells; `cubic` and `monotone` follow a cubic surface over the same fan that takes its slopes from the neighbouring cells and stays within the values around it. Zoomed out until a cell spans no more than a few pixels, the GPU layer draws the field from a regular lattice that holds the nearest cell of each of its nodes, built once per grid: the mesh would be millions of triangles in every frame there.

With the view bounds set (`updateCurrentBounds`), a data file of these domains is read like any other, only for the view: the model numbers neighbouring cells close together, so a view needs a few runs of the cell array and a small share of the file. The arrays keep their full length, empty outside the view, so a cell's number stays its position.

`onGridLoadProgress` reports both phases, e.g. for a progress display:

```ts
const unsubscribe = OMWeatherMapLayer.onGridLoadProgress(({ url, phase, loaded, total }) => {
	// phase: 'download' (loaded of total bytes), 'triangulate', then 'ready' or 'error'
});
```

On a cross-origin isolated page every worker shares one copy of the grid and its mesh. Elsewhere it has to be copied, so two workers receive a copy each and render the tiles of that grid.

## Indexed GRIB2 files (NOAA GFS archive)

The protocol also reads GRIB2 files that come with an NCEP `.idx` inventory, such as NOAA's GFS archive on AWS Open Data (`noaa-gfs-bdp-pds`, every run since 2021). The inventory lists the byte offset of every message in the file, so a variable costs one small index fetch and one range request for its message; nothing else of the multi-hundred-megabyte file is downloaded. The message is decoded in the browser (complex packing with spatial differencing, as NCEP writes it) and cached, so other viewports and derived variables (wind speed from the components) reuse it. Its bytes go through the block cache of the `.om` reads (`fileReaderConfig.cache`), in blocks of that cache's size: with a persistent cache they survive a reload, they count towards its one budget, and `clearBlockCache()` removes them. A prefetch only downloads into that cache; a few decoded fields are kept in memory on top for repeat reads. The GRIB reader is a chunk of its own that the protocol loads with the first such URL, so a page showing `.om` files only does not download it. The server has to answer range requests: a response with the whole file is rejected, not downloaded. The source's attribution names the producer of the data (NOAA, ECMWF) next to Open-Meteo. The GPU layer is not a map source and shows no attribution: a host drawing an index URL with it has to show the producer's credit itself, which `getProtocolInstance(settings).omFileReader.gribAttribution(indexUrl)` returns as HTML. ECMWF's licence (CC BY 4.0) requires that credit.

The om URL names the **index file**, and since its path has no Open-Meteo domain segment, the grid comes from a `domain` parameter. The file has to hold that grid: a field of another size is rejected. On an `.om` URL the path keeps naming the domain, and a `domain` parameter contradicting it is an error:

```ts
// GFS 0.25°, run 2026-10-27 00Z, forecast hour 3
const omUrl = `https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20261027/00/atmos/gfs.t00z.pgrb2.0p25.f003.idx?domain=ncep_gfs025&variable=temperature_2m`;

// GFS 0.13° surface fluxes on the native Gaussian grid
const sfluxUrl = `https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20261027/00/atmos/gfs.t00z.sfluxgrbf003.grib2.idx?domain=ncep_gfs013&variable=temperature_2m`;
```

Variables are requested by their Open-Meteo names. The helpers around the indexes have their own entry point, `@openmeteo/weather-map-layer/grib`: `gfsGribVariable(name)` tells which GRIB record a name reads, with the unit conversion applied (Kelvin to °C, Pa to hPa, kg/m²/s to mm/h), and `gfsStoredVariables(parseGribIndex(text))` lists the names an inventory holds, so a UI can offer them. The derivation rules apply as for `.om` files: `wind_speed_10m` is derived from `UGRD`/`VGRD`, `dew_point_2m` is read as stored where the product has `DPT`. The 0.25° output is split over `pgrb2` and `pgrb2b`; a pressure level the first file lacks is looked up in the second one by the protocol. GFS stores precipitation and showers as rates, so they are per hour without a `delta_time_hours` parameter. Radiation, the heat fluxes and the UV index only exist as averages over a period, and are shown as stored: the period restarts every six hours, so forecast hour 3 holds the mean of hours 0 to 3 and forecast hour 6 that of hours 0 to 6. The precipitation family's `rain` and `snowfall`, which derive from the water equivalent the `.om` files store, have no GFS record and are not available.

See `examples/gfs-archive.html` for a run and forecast hour picker over the archive.

### ECMWF open data

ECMWF's open data (`data.ecmwf.int`, the last four days; mirrored on AWS as `ecmwf-forecasts`, back to 2023) is read the same way. Its indexes are `.index` files with one JSON object per message, the GRIB file is the same URL ending in `.grib2`, and the messages are CCSDS-compressed:

```ts
// IFS 0.25°, run 2026-12-09 00Z, forecast hour 3
const omUrl = `https://data.ecmwf.int/forecasts/20261209/00z/ifs/0p25/oper/20261209000000-3h-oper-fc.index?domain=ecmwf_ifs025&variable=temperature_2m`;
```

`ecmwfGribVariable(name)` and `ecmwfStoredVariables(parseEcmwfIndex(text))` are the counterparts of the GFS functions, from the same entry point. `precipitation` is the precipitation rate at the valid time (`tprate`); the sums ECMWF accumulates from the start of the run (`tp`, snowfall, radiation) are not read, and neither are the members of the ensemble files.

See `examples/ecmwf-archive.html` for a run and forecast hour picker over Google's mirror of the open data (`storage.googleapis.com/ecmwf-open-data`), which keeps every run.

### Credits

The CCSDS decoding follows the decoder of [libaec](https://github.com/MathisRosenhauer/libaec), which is under the BSD 2-Clause licence: Copyright 2026 Mathis Rosenhauer, Moritz Hanke, Joerg Behrens, Luis Kornblueh. The test fixture `src/tests/fixtures/ecmwf-r-10hpa.grib2` is one message of ECMWF's open data, © ECMWF, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Seamless Composite Domains

Several domains support a **seamless mode**: a composite of a base model and one or more finer regional ones. At every point the finest model that is active at the current zoom level and has data there is shown, so the map switches to a finer model over its area and falls back to the coarser one elsewhere.

The protocol handler resolves the seamless domain on the client side: the `latest.json` metadata is fetched from the base model, every layer is requested at the base model's run and time step, and tiles are composited per pixel from the active sub-domains. Regional models with a shorter forecast horizon drop out past it (`maxForecastHours`), so a composite stays valid for the full range of its base model.

### Available seamless domains

| Domain value           | Constituent models (finest → base)                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `dwd_icon_seamless`    | dwd_icon_d2_native (zoom 3+) → dwd_icon_eu_native (zoom 2+) → dwd_icon_global_native                       |
| `ncep_gfs_seamless`    | ncep_rrfs_conus (zoom 3+) → ncep_rrfs_north_america (zoom 2+) → ncep_gfs025                                |
| `meteofrance_seamless` | meteofrance_arome_france0025 (zoom 3+) → meteofrance_arpege_europe (zoom 2+) → meteofrance_arpege_world025 |
| `cmc_gem_seamless`     | cmc_gem_hrdps_west (zoom 4+) → cmc_gem_hrdps (zoom 3+) → cmc_gem_rdps_10km (zoom 2+) → cmc_gem_gdps_15km   |
| `jma_seamless`         | jma_msm (zoom 3+) → jma_gsm                                                                                |
| `ukmo_seamless`        | ukmo_uk_deterministic_2km (zoom 3+) → ukmo_global_deterministic_10km                                       |
| `knmi_seamless`        | knmi_harmonie_arome_netherlands (zoom 3+) → knmi_harmonie_arome_europe                                     |
| `chmi_seamless`        | chmi_aladin_cz_1km (zoom 3+) → chmi_aladin_central_europe_2km                                              |

A ready-to-run example is available at `examples/seamless.html`.

## License

This project is licensed under the [GNU General Public License v2.0](LICENSE).
