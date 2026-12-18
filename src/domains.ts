import type { Domain, GridData, SeamlessDomain } from './types';

export const domainGroups = [
	// { value: 'bom', label: 'BOM Australia' },
	{ value: 'cams', label: 'CAMS' },
	{ value: 'chmi', label: 'CHMI' },
	{ value: 'cma', label: 'CMA China' },
	{ value: 'dmi', label: 'DMI Denmark' },
	{ value: 'dwd', label: 'DWD Germany' },
	{ value: 'ecmwf', label: 'ECMWF' },
	{ value: 'cmc_gem', label: 'GEM Canada' },
	{ value: 'geosphere', label: 'Geosphere Austria' },
	{ value: 'ncep', label: 'NOAA U.S.' },
	{ value: 'italia_meteo', label: 'ItaliaMeteo' },
	{ value: 'jma', label: 'JMA Japan' },
	{ value: 'kma', label: 'KMA Korea' },
	{ value: 'knmi', label: 'KNMI Netherlands' },
	{ value: 'meteofrance', label: 'Météo-France' },
	{ value: 'metno', label: 'MET Norway' },
	{ value: 'meteoswiss', label: 'MeteoSwiss' },
	{ value: 'ukmo', label: 'UKMO' }
];

// Grids of the base (last) layer of each seamless composite, shared with the
// concrete domain entry so the composite's `grid` cannot drift from it.
const DWD_ICON_GRID: GridData = {
	type: 'regular',
	nx: 2879,
	ny: 1441,
	latMin: -90,
	lonMin: -180,
	dx: 0.125,
	dy: 0.125,
	zoom: 1
};

const NCEP_GFS025_GRID: GridData = {
	type: 'regular',
	nx: 1440,
	ny: 721,
	latMin: -90,
	lonMin: -180,
	dx: 0.25,
	dy: 0.25,
	zoom: 1
};

// RRFS v1 runs on the exact HRRR CONUS grid (1799×1059 Lambert conformal, 3 km),
// shared by the hourly, 15-minutely and ensemble products.
const NCEP_RRFS_CONUS_GRID: GridData = {
	type: 'projectedFromBounds',
	nx: 1799,
	ny: 1059,
	latitude: [21.138, 47.8424],
	longitude: [-122.72, -60.918],
	zoom: 3.5,
	projection: {
		λ0: -97.5,
		ϕ0: 0,
		ϕ1: 38.5,
		ϕ2: 38.5,
		name: 'LambertConformalConicProjection'
	}
};

const METEOFRANCE_ARPEGE_WORLD025_GRID: GridData = {
	type: 'regular',
	nx: 1440,
	ny: 721,
	latMin: -90,
	lonMin: -180,
	dx: 0.25,
	dy: 0.25,
	zoom: 1
};

const CMC_GEM_GDPS_15KM_GRID: GridData = {
	type: 'regular',
	nx: 2400,
	ny: 1201,
	latMin: -90,
	lonMin: -180,
	dx: 0.15,
	dy: 0.15,
	zoom: 1
};

const JMA_GSM_GRID: GridData = {
	type: 'regular',
	nx: 720,
	ny: 361,
	latMin: -90,
	lonMin: -180,
	dx: 0.5,
	dy: 0.5,
	zoom: 1
};

const UKMO_GLOBAL_DETERMINISTIC_10KM_GRID: GridData = {
	type: 'regular',
	nx: 2560,
	ny: 1920,
	latMin: -90,
	lonMin: -180,
	dx: 360 / 2560,
	dy: 180 / 1920,
	zoom: 1
};

const KNMI_HARMONIE_AROME_EUROPE_GRID: GridData = {
	type: 'projectedFromBounds',
	nx: 676,
	ny: 564,
	latitude: [39.740627, 62.619324],
	longitude: [-25.162262, 38.75702],
	zoom: 3.5,
	projection: {
		rotatedLat: -35,
		rotatedLon: -8,
		name: 'RotatedLatLonProjection'
	}
};

const CHMI_ALADIN_CENTRAL_EUROPE_2KM_GRID: GridData = {
	type: 'projectedFromGeographicOrigin',
	nx: 1053,
	ny: 837,
	latitude: 38.599,
	longitude: 1.334,
	dx: 2325,
	dy: 2325,
	zoom: 4,
	projection: {
		λ0: 17,
		ϕ0: 46.244,
		ϕ1: 46.244,
		ϕ2: 46.244,
		radius: 6371229,
		name: 'LambertConformalConicProjection'
	}
};

// Native ICON grids: the icosahedral meshes the models run on, in DWD's cell
// order, shared by every domain written on the same mesh. Their cells are
// located through the cell index the backend publishes next to the data. The
// data mirror does not serve that static path, hence the S3 URLs.

// DWD grid 26 (R3B07, 13 km)
const DWD_ICON_GLOBAL_NATIVE_GRID: GridData = {
	type: 'latband',
	nx: 2949120,
	ny: 1,
	geometry: 'https://openmeteo.s3.amazonaws.com/data/dwd_icon_global_native/static/grid.bin',
	zoom: 1
};

// DWD grid 62 (R3B08, 6.6 km)
const DWD_ICON_EU_NATIVE_GRID: GridData = {
	type: 'latband',
	nx: 768608,
	ny: 1,
	geometry: 'https://openmeteo.s3.amazonaws.com/data/dwd_icon_eu_native/static/grid.bin',
	zoom: 3.2
};

// DWD grid 63 (R2B08, 10 km)
const DWD_ICON_EU_EPS_NATIVE_GRID: GridData = {
	type: 'latband',
	nx: 342428,
	ny: 1,
	geometry: 'https://openmeteo.s3.amazonaws.com/data/dwd_icon_eu_eps_native/static/grid.bin',
	zoom: 3.2
};

// DWD grid 47 (2 km)
const DWD_ICON_D2_NATIVE_GRID: GridData = {
	type: 'latband',
	nx: 542040,
	ny: 1,
	geometry: 'https://openmeteo.s3.amazonaws.com/data/dwd_icon_d2_native/static/grid.bin',
	zoom: 5.2
};

// -------------------------------------------------------------------------
// Seamless composite domains
// -------------------------------------------------------------------------
// A composite is served at its base layer's run: its `latest.json` resolves
// through the base, and every layer is requested at that run and valid time.
// So `time_interval` and `model_interval` are the base layer's, which is what
// time stepping and run selection in consumers use. A finer layer with a
// denser cadence never adds steps or runs the base does not have.

const seamlessDomains: SeamlessDomain[] = [
	/**
	 * DWD ICON Seamless
	 *
	 * Automatically selects the best-available DWD model for the current zoom
	 * level, falling back to the coarser one outside its data:
	 *   zoom 0+  → dwd_icon   (global, 0.125°)
	 *   zoom 2+  → dwd_icon_eu (Europe, 0.0625°)
	 *   zoom 3+  → dwd_icon_d2 (Germany, 0.02°)
	 *
	 * The URL format is identical to a regular domain – just replace the domain
	 * name segment with 'dwd_icon_seamless':
	 *   om://…/data_spatial/dwd_icon_seamless/…/…om?variable=…
	 */
	{
		type: 'seamless',
		value: 'dwd_icon_seamless',
		label: 'DWD ICON Seamless',
		grid: DWD_ICON_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly',
		layers: [
			{ domainValue: 'dwd_icon_d2', minZoom: 3, maxForecastHours: 48 },
			{ domainValue: 'dwd_icon_eu', minZoom: 2, maxForecastHours: 120 },
			{ domainValue: 'dwd_icon', minZoom: 0 }
		]
	},

	/**
	 * NCEP GFS + RRFS Seamless
	 *
	 * Automatically selects the best NCEP model for the current zoom level:
	 *   zoom 0+  → ncep_gfs025             (global, 0.25°)
	 *   zoom 2+  → ncep_rrfs_north_america (North America, ~12 km, Rotated LatLon)
	 *   zoom 3+  → ncep_rrfs_conus         (CONUS, ~3 km, Lambert Conformal)
	 */
	{
		type: 'seamless',
		value: 'ncep_gfs_seamless',
		label: 'GFS Seamless',
		grid: NCEP_GFS025_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly',
		layers: [
			{ domainValue: 'ncep_rrfs_conus', minZoom: 3, maxForecastHours: 84 },
			{ domainValue: 'ncep_rrfs_north_america', minZoom: 2, maxForecastHours: 84 },
			{ domainValue: 'ncep_gfs025', minZoom: 0 }
		]
	},

	/**
	 * Météo-France Seamless
	 *
	 * Automatically selects the best MF model for the current zoom level:
	 *   zoom 0+  → meteofrance_arpege_world025   (global, 0.25°)
	 *   zoom 2+  → meteofrance_arpege_europe      (Europe, 0.1°)
	 *   zoom 3+  → meteofrance_arome_france0025   (France, 0.025°)
	 */
	{
		type: 'seamless',
		value: 'meteofrance_seamless',
		label: 'MF Seamless',
		grid: METEOFRANCE_ARPEGE_WORLD025_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly',
		layers: [
			{
				domainValue: 'meteofrance_arome_france0025',
				minZoom: 3,
				maxForecastHours: 51
			},
			{
				domainValue: 'meteofrance_arpege_europe',
				minZoom: 2,
				maxForecastHours: 102
			},
			{ domainValue: 'meteofrance_arpege_world025', minZoom: 0 }
		]
	},

	/**
	 * GEM Canada Seamless
	 *
	 * Automatically selects the best GEM model for the current zoom level:
	 *   zoom 0+  → cmc_gem_gdps_15km  (global, 0.15°)
	 *   zoom 2+  → cmc_gem_rdps_10km  (North America, ~10 km, Rotated LatLon)
	 *   zoom 3+  → cmc_gem_hrdps (Canada, ~2.5 km, Rotated LatLon)
	 *   zoom 4+  → cmc_gem_hrdps_west (Canada, ~1 km, Rotated LatLon)
	 */
	{
		type: 'seamless',
		value: 'cmc_gem_seamless',
		label: 'GEM Seamless',
		grid: CMC_GEM_GDPS_15KM_GRID,
		time_interval: 'hourly',
		model_interval: '12_hourly',
		layers: [
			{ domainValue: 'cmc_gem_hrdps_west', minZoom: 4, maxForecastHours: 48 },
			{ domainValue: 'cmc_gem_hrdps', minZoom: 3, maxForecastHours: 48 },
			{ domainValue: 'cmc_gem_rdps_10km', minZoom: 2, maxForecastHours: 84 },
			{ domainValue: 'cmc_gem_gdps_15km', minZoom: 0 }
		]
	},

	/**
	 * JMA Seamless
	 *
	 * Automatically selects the best JMA model for the current zoom level:
	 *   zoom 0+  → jma_gsm  (global, 0.5°)
	 *   zoom 3+  → jma_msm  (Japan, 0.0625°/0.05°)
	 */
	{
		type: 'seamless',
		value: 'jma_seamless',
		label: 'JMA Seamless',
		grid: JMA_GSM_GRID,
		time_interval: '6_hourly',
		model_interval: '6_hourly',
		layers: [
			{ domainValue: 'jma_msm', minZoom: 3, maxForecastHours: 78 },
			{ domainValue: 'jma_gsm', minZoom: 0 }
		]
	},

	/**
	 * UK Met Office Seamless
	 *
	 * Automatically selects the best UKMO model for the current zoom level:
	 *   zoom 0+  → ukmo_global_deterministic_10km  (global, ~10 km)
	 *   zoom 3+  → ukmo_uk_deterministic_2km        (UK, 2 km, LAEA)
	 */
	{
		type: 'seamless',
		value: 'ukmo_seamless',
		label: 'UKMO Seamless',
		grid: UKMO_GLOBAL_DETERMINISTIC_10KM_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly',
		layers: [
			{
				domainValue: 'ukmo_uk_deterministic_2km',
				minZoom: 3,
				maxForecastHours: 126
			},
			{ domainValue: 'ukmo_global_deterministic_10km', minZoom: 0 }
		]
	},

	/**
	 * KNMI Seamless
	 *
	 * Automatically selects the best KNMI model for the current zoom level:
	 *   zoom 0+  → knmi_harmonie_arome_europe       (Europe, ~2.5 km, Rotated LatLon)
	 *   zoom 3+  → knmi_harmonie_arome_netherlands  (Netherlands, 0.029°/0.018°)
	 */
	{
		type: 'seamless',
		value: 'knmi_seamless',
		label: 'KNMI Seamless',
		grid: KNMI_HARMONIE_AROME_EUROPE_GRID,
		time_interval: 'hourly',
		model_interval: 'hourly',
		layers: [
			{
				domainValue: 'knmi_harmonie_arome_netherlands',
				minZoom: 3,
				maxForecastHours: 48
			},
			{ domainValue: 'knmi_harmonie_arome_europe', minZoom: 0 }
		]
	},

	/**
	 * CHMI Seamless
	 *
	 * Automatically selects the best CHMI model for the current zoom level:
	 *   zoom 0+  → chmi_aladin_central_europe_2km  (Central Europe, ~2.3 km, Lambert Conformal)
	 *   zoom 3+  → chmi_aladin_cz_1km              (Czech Republic, ~1 km, Lambert Conformal)
	 */
	{
		type: 'seamless',
		value: 'chmi_seamless',
		label: 'Aladin Seamless',
		grid: CHMI_ALADIN_CENTRAL_EUROPE_2KM_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly',
		layers: [
			{
				domainValue: 'chmi_aladin_cz_1km',
				minZoom: 3,
				maxForecastHours: 48
			},
			{ domainValue: 'chmi_aladin_central_europe_2km', minZoom: 0 }
		]
	}
];

export const domainOptions: Array<Domain> = [
	...seamlessDomains,

	// BOM
	// {
	// 	value: 'bom_access_global',
	// 	label: 'BOM Global',
	// 	grid: {
	//    type: 'regular',
	// 		nx: 2048,
	// 		ny: 1536,
	// 		latMin: -89.941406,
	// 		lonMin: -179.912109,
	// 		dx: 360 / 2048,
	// 		dy: 180 / 1536,
	// 		zoom: 1,
	// 	},
	// 	time_interval: 'hourly',
	// },

	// CAMS
	{
		value: 'cams_global',
		label: 'CAMS Global',
		grid: {
			type: 'regular',
			nx: 900,
			ny: 451,
			latMin: -90,
			lonMin: -180,
			dx: 0.4,
			dy: 0.4,
			zoom: 1
		},
		time_interval: 'hourly', // not all variables, some are 'hourly', some are '3_hourly'
		model_interval: '12_hourly'
	},
	{
		value: 'cams_global_greenhouse_gases',
		label: 'CAMS Global Greenhouse Gases',
		grid: {
			type: 'regular',
			nx: 3600,
			ny: 1801,
			latMin: -90,
			lonMin: -180,
			dx: 0.1,
			dy: 0.1,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: 'daily'
	},
	{
		value: 'cams_europe',
		label: 'CAMS Europe',
		grid: {
			type: 'regular',
			nx: 700,
			ny: 420,
			latMin: 71.95,
			lonMin: -24.95,
			dx: 0.1,
			dy: -0.1, // IMPORTANT: GRID is flipped! Therefore dy negative!
			zoom: 2
		},
		time_interval: 'hourly',
		model_interval: 'daily'
	},

	// CHMI
	{
		value: 'chmi_aladin_central_europe_2km',
		label: 'Aladin Central Europe 2km',
		grid: CHMI_ALADIN_CENTRAL_EUROPE_2KM_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'chmi_aladin_cz_1km',
		label: 'Aladin CZ 1km',
		grid: {
			type: 'regular',
			nx: 501,
			ny: 290,
			latitude: [48.5, 51.098],
			longitude: [12.0, 18.995],
			zoom: 4
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},

	// CMA
	{
		value: 'cma_grapes_global',
		label: 'CMA GRAPES Global',
		grid: {
			type: 'regular',
			nx: 2880,
			ny: 1440,
			latMin: -89.9375,
			lonMin: -180,
			dx: 0.125,
			dy: 0.125,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '6_hourly'
	},

	// DMI
	{
		value: 'dmi_harmonie_arome_europe',
		label: 'DMI Harmonie Arome Europe',
		grid: {
			type: 'projectedFromGeographicOrigin',
			nx: 1906,
			ny: 1606,
			latitude: 39.671,
			longitude: -25.421997,
			dx: 2000,
			dy: 2000,
			zoom: 4,
			projection: {
				λ0: 352,
				ϕ0: 55.5,
				ϕ1: 55.5,
				ϕ2: 55.5,
				radius: 6371229,
				name: 'LambertConformalConicProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},

	// DWD
	{
		value: 'dwd_icon',
		label: 'DWD ICON',
		grid: DWD_ICON_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'dwd_icon_global_native',
		label: 'DWD ICON Native',
		// The same run as dwd_icon before regridding
		grid: DWD_ICON_GLOBAL_NATIVE_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'dwd_aicon_global_native',
		label: 'DWD AICON Native',
		grid: DWD_ICON_GLOBAL_NATIVE_GRID,
		time_interval: '3_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'dwd_icon_eu',
		label: 'DWD ICON EU',
		grid: {
			type: 'regular',
			nx: 1377,
			ny: 657,
			latMin: 29.5,
			lonMin: -23.5,
			dx: 0.0625,
			dy: 0.0625,
			zoom: 3.2
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'dwd_icon_eu_native',
		label: 'DWD ICON EU Native',
		grid: DWD_ICON_EU_NATIVE_GRID,
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'dwd_icon_d2',
		label: 'DWD ICON D2',
		grid: {
			type: 'regular',
			nx: 1215,
			ny: 746,
			latMin: 43.18,
			lonMin: -3.94,
			dx: 0.02,
			dy: 0.02,
			zoom: 5.2
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'dwd_icon_d2_native',
		label: 'DWD ICON D2 Native',
		grid: DWD_ICON_D2_NATIVE_GRID,
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'dwd_icon_d2_native_15min',
		label: 'DWD ICON D2 Native 15min',
		grid: DWD_ICON_D2_NATIVE_GRID,
		time_interval: '15_minute',
		model_interval: '3_hourly'
	},
	{
		value: 'dwd_icon_d2_ruc_native',
		label: 'DWD ICON D2 RUC Native',
		grid: DWD_ICON_D2_NATIVE_GRID,
		time_interval: 'hourly',
		model_interval: 'hourly'
	},
	{
		value: 'dwd_icon_d2_ruc_native_15min',
		label: 'DWD ICON D2 RUC Native 15min',
		grid: DWD_ICON_D2_NATIVE_GRID,
		time_interval: '15_minute',
		model_interval: 'hourly'
	},
	// Not availabe yet
	// {
	// 	value: 'dwd_icon_d2_15min',
	// 	label: 'DWD ICON D2 15min',
	// 	grid: {
	// 		type: 'regular',
	// 		nx: 1215,
	// 		ny: 746,
	// 		latMin: 43.18,
	// 		lonMin: -3.94,
	// 		dx: 0.02,
	// 		dy: 0.02,
	// 		zoom: 5.2
	// 	},
	// 	time_interval: '15_minute',
	// 	model_interval: '3_hourly'
	// },
	{
		value: 'dwd_gwam',
		label: 'DWD GWAM',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 699,
			latMin: -85.25,
			lonMin: -180,
			dx: 0.25,
			dy: 0.25,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '12_hourly'
	},
	{
		value: 'dwd_ewam',
		label: 'DWD EWAM',
		grid: {
			type: 'regular',
			nx: 526,
			ny: 721,
			latMin: 30,
			lonMin: -10.5,
			dx: 0.1,
			dy: 0.05,
			zoom: 3.2
		},
		time_interval: 'hourly',
		model_interval: '12_hourly'
	},
	{
		value: 'dwd_icon_eps',
		label: 'DWD ICON EPS',
		grid: {
			type: 'regular',
			nx: 1439,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 0.25,
			dy: 0.25,
			zoom: 1
		},
		time_interval: 'hourly',
		model_interval: '12_hourly'
	},
	{
		value: 'dwd_icon_eu_eps',
		label: 'DWD ICON EU EPS',
		grid: {
			type: 'regular',
			nx: 689,
			ny: 329,
			latMin: 29.5,
			lonMin: -23.5,
			dx: 0.125,
			dy: 0.125,
			zoom: 3.2
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'dwd_icon_eu_eps_native',
		label: 'DWD ICON EU EPS Native',
		grid: DWD_ICON_EU_EPS_NATIVE_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'dwd_icon_d2_eps',
		label: 'DWD ICON D2 EPS',
		grid: {
			type: 'regular',
			nx: 1214, // Note: -1px difference to use the same weights as official
			ny: 745, // Note: -1px difference to use the same weights as official
			latMin: 43.18,
			lonMin: -3.94,
			dx: 0.02,
			dy: 0.02,
			zoom: 5.2
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'dwd_icon_d2_eps_native',
		label: 'DWD ICON D2 EPS Native',
		grid: DWD_ICON_D2_NATIVE_GRID,
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},

	// GFS
	{
		value: 'ncep_gfs025',
		label: 'GFS Global 0.25°',
		grid: NCEP_GFS025_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_gfs013',
		label: 'GFS Global 0.13°',
		grid: {
			type: 'regular',
			nx: 3072,
			ny: 1536,
			latMin: (-0.11714935 * (1536 - 1)) / 2,
			lonMin: -180,
			dx: 360 / 3072,
			dy: 0.11714935,
			zoom: 1
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_gefs05',
		label: 'GEFS 0.5°',
		grid: {
			type: 'regular',
			nx: 720,
			ny: 361,
			latMin: -90,
			lonMin: -180,
			dx: 0.5,
			dy: 0.5,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_gefs025',
		label: 'GEFS 0.25°',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 0.25,
			dy: 0.25,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_gfs_graphcast025',
		label: 'GFS GraphCast 0.25°',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 0.25,
			dy: 0.25,
			zoom: 1
		},
		time_interval: '6_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_aigfs025',
		label: 'GFS AIGFS 0.25°',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 0.25,
			dy: 0.25,
			zoom: 1
		},
		time_interval: '6_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_hgefs025_ensemble_mean',
		label: 'GFS HGEFS 0.25° Ensemble Mean',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 0.25,
			dy: 0.25,
			zoom: 1
		},
		time_interval: '6_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_hrrr_conus',
		label: 'GFS HRRR CONUS',
		grid: {
			type: 'projectedFromBounds',
			nx: 1799,
			ny: 1059,
			latitude: [21.138, 47.8424],
			longitude: [-122.72, -60.918],
			zoom: 3.5,
			projection: {
				λ0: -97.5,
				ϕ0: 0,
				ϕ1: 38.5,
				ϕ2: 38.5,
				name: 'LambertConformalConicProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: 'hourly'
	},
	{
		value: 'ncep_hrrr_conus_15min',
		label: 'GFS HRRR CONUS 15min',
		grid: {
			type: 'projectedFromBounds',
			nx: 1799,
			ny: 1059,
			latitude: [21.138, 47.8424],
			longitude: [-122.72, -60.918],
			zoom: 3.5,
			projection: {
				λ0: -97.5,
				ϕ0: 0,
				ϕ1: 38.5,
				ϕ2: 38.5,
				name: 'LambertConformalConicProjection'
			}
		},
		time_interval: '15_minute',
		model_interval: 'hourly'
	},
	{
		value: 'ncep_nbm_conus',
		label: 'GFS NBM CONUS',
		grid: {
			type: 'projectedFromGeographicOrigin',
			nx: 2345,
			ny: 1597,
			latitude: 19.229,
			longitude: 233.723 - 360,
			dx: 2539.7,
			dy: 2539.7,
			zoom: 3.5,
			projection: {
				λ0: 265 - 360,
				ϕ0: 0,
				ϕ1: 25,
				ϕ2: 25,
				radius: 6371200,
				name: 'LambertConformalConicProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: 'hourly'
	},
	{
		value: 'ncep_nam_conus',
		label: 'GFS NAM CONUS',
		grid: {
			type: 'projectedFromBounds',
			nx: 1799,
			ny: 1059,
			latitude: [21.138, 47.8424],
			longitude: [-122.72, -60.918],
			zoom: 3.5,
			projection: {
				λ0: -97.5,
				ϕ0: 0,
				ϕ1: 38.5,
				ϕ2: 38.5,
				name: 'LambertConformalConicProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_rrfs_north_america',
		label: 'GFS RRFS North America',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 1127,
			ny: 683,
			latitudeProjectionOrigin: -36.9303,
			longitudeProjectionOrigin: -61,
			dx: 0.1083,
			dy: 0.1083,
			zoom: 2.5,
			projection: {
				rotatedLat: 35,
				rotatedLon: 67,
				name: 'RotatedLatLonProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_rrfs_conus',
		label: 'GFS RRFS CONUS',
		grid: NCEP_RRFS_CONUS_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_rrfs_conus_15min',
		label: 'GFS RRFS CONUS 15min',
		grid: NCEP_RRFS_CONUS_GRID,
		time_interval: '15_minute',
		model_interval: 'hourly'
	},
	{
		value: 'ncep_rrfs_conus_ensemble',
		label: 'GFS RRFS CONUS Ensemble',
		grid: NCEP_RRFS_CONUS_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_gfswave025',
		label: 'GFS Wave 0.25°',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 0.25,
			dy: 0.25,
			zoom: 1
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ncep_gfswave016',
		label: 'GFS Wave 0.16°',
		grid: {
			type: 'regular',
			nx: 2160,
			ny: 406,
			latMin: -15,
			lonMin: -180,
			dx: 360 / 2160,
			dy: (52.5 + 15) / (406 - 1),
			zoom: 1
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},

	// ECWMF
	{
		value: 'ecmwf_ifs025',
		label: 'ECMWF IFS 0.25°',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 360 / 1440,
			dy: 180 / (721 - 1),
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ecmwf_ifs025_ensemble',
		label: 'ECMWF IFS 0.25° Ensemble',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 360 / 1440,
			dy: 180 / (721 - 1),
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ecmwf_aifs025_single',
		label: 'ECMWF AIFS 0.25° Single ',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 360 / 1440,
			dy: 180 / (721 - 1),
			zoom: 1
		},
		time_interval: '6_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ecmwf_aifs025_ensemble',
		label: 'ECMWF AIFS 0.25° Ensemble',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 360 / 1440,
			dy: 180 / (721 - 1),
			zoom: 1
		},
		time_interval: '6_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ecmwf_ifs',
		label: 'ECMWF IFS HRES',
		grid: {
			type: 'gaussian',
			nx: 6599680,
			ny: 1,
			zoom: 3.2,
			gaussianGridLatitudeLines: 1280
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ecmwf_wam025',
		label: 'ECMWF WAM 0.25°',
		grid: {
			type: 'regular',
			nx: 1440,
			ny: 721,
			latMin: -90,
			lonMin: -180,
			dx: 360 / 1440,
			dy: 180 / (721 - 1),
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ecmwf_wam',
		label: 'ECMWF WAM',
		grid: {
			type: 'gaussian',
			nx: 6599680,
			ny: 1,
			zoom: 3.2,
			gaussianGridLatitudeLines: 1280
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ecmwf_seas5_monthly',
		label: 'ECMWF SEAS5',
		grid: {
			type: 'gaussian',
			nx: 421120,
			ny: 1,
			zoom: 3.2,
			gaussianGridLatitudeLines: 320
		},
		time_interval: 'monthly',
		model_interval: 'monthly'
	},
	// Ensemble
	// {
	// 	value: 'ecmwf_ec46',
	// 	label: 'ECMWF EC46',
	// 	grid: {
	// 		type: 'gaussian',
	// 		nx: 421120,
	// 		ny: 1,
	// 		zoom: 3.2,
	// 		gaussianGridLatitudeLines: 320
	// 	},
	// 	time_interval: 'daily',
	// 	model_interval: 'daily'
	// },
	{
		value: 'ecmwf_ec46_ensemble_mean',
		label: 'ECMWF EC46 Ensemble Mean',
		grid: {
			type: 'gaussian',
			nx: 421120,
			ny: 1,
			zoom: 3.2,
			gaussianGridLatitudeLines: 320
		},
		time_interval: 'daily',
		model_interval: 'daily'
	},
	{
		value: 'ecmwf_ec46_weekly',
		label: 'ECMWF EC46 Weekly',
		grid: {
			type: 'gaussian',
			nx: 421120,
			ny: 1,
			zoom: 3.2,
			gaussianGridLatitudeLines: 320
		},
		time_interval: 'weekly_on_monday',
		model_interval: 'daily'
	},

	// GEM
	{
		value: 'cmc_gem_gdps_15km',
		label: 'GEM Global',
		grid: CMC_GEM_GDPS_15KM_GRID,
		time_interval: 'hourly',
		model_interval: '12_hourly'
	},
	{
		value: 'cmc_gem_gdps_15km_upper_level',
		label: 'GEM Global Upper Level',
		grid: {
			type: 'regular',
			nx: 2400,
			ny: 1201,
			latMin: -90,
			lonMin: -180,
			dx: 0.15,
			dy: 0.15,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '12_hourly'
	},
	{
		value: 'cmc_gem_hrdps',
		label: 'GEM HRDPS Continental',
		grid: {
			type: 'projectedFromBounds',
			nx: 2540,
			ny: 1290,
			latitude: [39.626034, 47.876457],
			longitude: [-133.62952, -40.708557],
			zoom: 1,
			projection: {
				rotatedLat: -36.0885,
				rotatedLon: 245.305,
				name: 'RotatedLatLonProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'cmc_gem_hrdps_west',
		label: 'GEM HRDPS West',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 1330,
			ny: 1180,
			latitudeProjectionOrigin: 5.308595 + 1180 * -0.00899,
			longitudeProjectionOrigin: -22.18489,
			dx: 0.00899,
			dy: 0.00899,
			zoom: 1,
			projection: {
				rotatedLat: 33.443381,
				rotatedLon: 86.463574,
				name: 'RotatedLatLonProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '12_hourly'
	},
	{
		value: 'cmc_gem_rdps_10km',
		label: 'GEM Regional',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 1140,
			ny: 1045,
			latitudeProjectionOrigin: -48.806,
			longitudeProjectionOrigin: 306.141 - 360,
			dx: 0.090298,
			dy: 0.090298,
			zoom: 1,
			projection: {
				rotatedLat: -31.7583 * -1,
				rotatedLon: 267.597 + 180 - 360,
				name: 'RotatedLatLonProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'cmc_gem_geps',
		label: 'GEM Global Ensemble',
		grid: {
			type: 'regular',
			nx: 720,
			ny: 361,
			latMin: -90,
			lonMin: -180,
			dx: 0.5,
			dy: 0.5,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '12_hourly'
	},

	// Geosphere Austria
	{
		value: 'geosphere_claef_austria',
		label: 'Geosphere C-LAEF Austria',
		grid: {
			type: 'regular',
			nx: 1300,
			ny: 945,
			latMin: 43.002,
			lonMin: 5.0317,
			dx: 0.0135,
			dy: 0.009,
			zoom: 1
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},

	// ItaliaMeteo
	{
		value: 'italia_meteo_arpae_icon_2i',
		label: 'IM ARPAE ICON 2i',
		grid: {
			type: 'regular',
			nx: 761,
			ny: 761,
			latMin: 33.7,
			lonMin: 3,
			dx: 0.025,
			dy: 0.02,
			zoom: 5.2
		},
		time_interval: 'hourly',
		model_interval: '12_hourly'
	},

	// JMA
	{
		value: 'jma_gsm',
		label: 'JMA GSM',
		grid: JMA_GSM_GRID,
		time_interval: '6_hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'jma_msm',
		label: 'JMA MSM',
		grid: {
			type: 'regular',
			nx: 481,
			ny: 505,
			latMin: 22.4,
			lonMin: 120,
			dx: 0.0625,
			dy: 0.05,
			zoom: 1
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'jma_msm_upper_level',
		label: 'JMA MSM Upper Level',
		grid: {
			type: 'regular',
			nx: 241,
			ny: 253,
			latMin: 22.4,
			lonMin: 120,
			dx: 0.125,
			dy: 0.1,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '3_hourly'
	},

	// MeteoFrance
	{
		value: 'meteofrance_arpege_world025',
		label: 'MF ARPEGE World',
		grid: METEOFRANCE_ARPEGE_WORLD025_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'meteofrance_arpege_europe',
		label: 'MF ARPEGE Europe',
		grid: {
			type: 'regular',
			nx: 741,
			ny: 521,
			latMin: 20,
			lonMin: -32,
			dx: 0.1,
			dy: 0.1,
			zoom: 3.5
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'meteofrance_arome_france0025',
		label: 'MF AROME France',
		grid: {
			type: 'regular',
			nx: 1121,
			ny: 717,
			latMin: 37.5,
			lonMin: -12,
			dx: 0.025,
			dy: 0.025,
			zoom: 5.2
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'meteofrance_arome_france0025_15min',
		label: 'MF AROME France 15min',
		grid: {
			type: 'regular',
			nx: 1121,
			ny: 717,
			latMin: 37.5,
			lonMin: -12,
			dx: 0.025,
			dy: 0.025,
			zoom: 5.2
		},
		time_interval: '15_minute',
		model_interval: 'hourly'
	},

	{
		value: 'meteofrance_arome_france_hd',
		label: 'MF AROME France HD',
		grid: {
			type: 'regular',
			nx: 2801,
			ny: 1791,
			latMin: 37.5,
			lonMin: -12,
			dx: 0.01,
			dy: 0.01,
			zoom: 5.2
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'meteofrance_arome_france_hd_15min',
		label: 'MF AROME France HD 15min',
		grid: {
			type: 'regular',
			nx: 2801,
			ny: 1791,
			latMin: 37.5,
			lonMin: -12,
			dx: 0.01,
			dy: 0.01,
			zoom: 5.2
		},
		time_interval: '15_minute',
		model_interval: 'hourly'
	},
	{
		value: 'meteofrance_wave',
		label: 'MF Wave',
		grid: {
			type: 'regular',
			nx: 4320,
			ny: 2041,
			latMin: -80 + 1 / 24,
			lonMin: -180 + 1 / 24,
			dx: 1 / 12,
			dy: 1 / 12,
			zoom: 1
		},
		time_interval: '3_hourly',
		model_interval: '12_hourly',
		wave_directions_towards: true
	},
	{
		value: 'meteofrance_currents',
		label: 'MF Currents',
		grid: {
			type: 'regular',
			nx: 4320,
			ny: 2041,
			latMin: -80 + 1 / 24,
			lonMin: -180 + 1 / 24,
			dx: 1 / 12,
			dy: 1 / 12,
			zoom: 1
		},
		time_interval: 'hourly',
		model_interval: 'daily'
	},
	{
		value: 'meteofrance_sea_surface_temperature',
		label: 'MF Sea Surface Temperature',
		grid: {
			type: 'regular',
			nx: 4320,
			ny: 2041,
			latMin: -80 + 1 / 24,
			lonMin: -180 + 1 / 24,
			dx: 1 / 12,
			dy: 1 / 12,
			zoom: 1
		},
		time_interval: '6_hourly',
		model_interval: 'daily'
	},

	// MetNo
	{
		value: 'metno_nordic_pp',
		label: 'MET Norway Nordic',
		grid: {
			type: 'projectedFromBounds',
			nx: 1796,
			ny: 2321,
			latitude: [52.30272, 72.18527],
			longitude: [1.9184653, 41.764282],
			zoom: 4,
			projection: {
				λ0: 15,
				ϕ0: 63,
				ϕ1: 63,
				ϕ2: 63,
				name: 'LambertConformalConicProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: 'hourly'
	},

	// KMA
	{
		value: 'kma_gdps',
		label: 'KMA GDPS 12km',
		grid: {
			type: 'regular',
			nx: 2560,
			ny: 1920,
			latMin: -90 + 180 / 1920 / 2,
			lonMin: -180 + 360 / 2560 / 2,
			dx: 360 / 2560,
			dy: 180 / 1920,
			zoom: 2
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	// Currently not available
	// {
	// 	value: 'kma_ldps',
	// 	label: 'KMA LDPS 1.5km',
	// 	grid: {
	// 		type: 'projectedFromGeographicOrigin',
	// 		nx: 602,
	// 		ny: 781,
	// 		latitude: 32.2569,
	// 		longitude: 121.834,
	// 		dx: 1500,
	// 		dy: 1500,
	// 		zoom: 5.5,
	// 		projection: {
	// 			λ0: 126,
	// 			ϕ0: 38,
	// 			ϕ1: 30,
	// 			ϕ2: 60,
	// 			radius: 6371229,
	// 			name: 'LambertConformalConicProjection'
	// 		}
	// 	},
	// 	time_interval: 'hourly',
	// 	model_interval: '3_hourly'
	// },

	// KNMI
	{
		value: 'knmi_harmonie_arome_europe',
		label: 'KNMI Harmonie Arome Europe',
		grid: KNMI_HARMONIE_AROME_EUROPE_GRID,
		time_interval: 'hourly',
		model_interval: 'hourly'
	},
	{
		value: 'knmi_harmonie_arome_netherlands',
		label: 'KNMI Harmonie Arome Netherlands',
		grid: {
			type: 'regular',
			nx: 390,
			ny: 390,
			latMin: 49,
			lonMin: 0,
			dx: 0.029,
			dy: 0.018,
			zoom: 6
		},
		time_interval: 'hourly',
		model_interval: 'hourly'
	},

	// MeteoSwiss ICON
	{
		value: 'meteoswiss_icon_ch1',
		label: 'MeteoSwiss ICON CH1',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 1089,
			ny: 705,
			latitudeProjectionOrigin: -4.06,
			longitudeProjectionOrigin: -6.46,
			dx: 0.01,
			dy: 0.01,
			zoom: 5.2,
			projection: {
				rotatedLat: 43.0,
				rotatedLon: 190.0,
				name: 'RotatedLatLonProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'meteoswiss_icon_ch1_ensemble',
		label: 'MeteoSwiss ICON CH1 Ensemble',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 1089,
			ny: 705,
			latitudeProjectionOrigin: -4.06,
			longitudeProjectionOrigin: -6.46,
			dx: 0.01,
			dy: 0.01,
			zoom: 5.2,
			projection: {
				rotatedLat: 43.0,
				rotatedLon: 190.0,
				name: 'RotatedLatLonProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '3_hourly'
	},
	{
		value: 'meteoswiss_icon_ch2',
		label: 'MeteoSwiss ICON CH2',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 545,
			ny: 353,
			latitudeProjectionOrigin: -4.06,
			longitudeProjectionOrigin: -6.46,
			dx: 0.02,
			dy: 0.02,
			zoom: 5.2,
			projection: {
				rotatedLat: 43.0,
				rotatedLon: 190.0,
				name: 'RotatedLatLonProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'meteoswiss_icon_ch2_ensemble',
		label: 'MeteoSwiss ICON CH2 Ensemble',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 545,
			ny: 353,
			latitudeProjectionOrigin: -4.06,
			longitudeProjectionOrigin: -6.46,
			dx: 0.02,
			dy: 0.02,
			zoom: 5.2,
			projection: {
				rotatedLat: 43.0,
				rotatedLon: 190.0,
				name: 'RotatedLatLonProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},

	// UKMO
	{
		value: 'ukmo_global_deterministic_10km',
		label: 'UK Met Office 10km',
		grid: UKMO_GLOBAL_DETERMINISTIC_10KM_GRID,
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ukmo_uk_deterministic_2km',
		label: 'UK Met Office 2km',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 1042,
			ny: 970,
			latitudeProjectionOrigin: -1036000,
			longitudeProjectionOrigin: -1158000,
			dx: 2000,
			dy: 2000,
			zoom: 4,
			projection: {
				λ0: -2.5,
				ϕ1: 54.9,
				radius: 6371229,
				name: 'LambertAzimuthalEqualAreaProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: 'hourly'
	},
	{
		value: 'ukmo_global_ensemble_20km',
		label: 'UK Met Office 20km Ensemble',
		grid: {
			type: 'regular',
			nx: 1280,
			ny: 960,
			latMin: -90,
			lonMin: -180,
			dx: 360 / 1280,
			dy: 180 / 960,
			zoom: 1
		},
		time_interval: 'hourly',
		model_interval: '6_hourly'
	},
	{
		value: 'ukmo_uk_ensemble_2km',
		label: 'UK Met Office 2km Ensemble',
		grid: {
			type: 'projectedFromProjectedOrigin',
			nx: 1042,
			ny: 970,
			latitudeProjectionOrigin: -1036000,
			longitudeProjectionOrigin: -1158000,
			dx: 2000,
			dy: 2000,
			zoom: 4,
			projection: {
				λ0: -2.5,
				ϕ1: 54.9,
				radius: 6371229,
				name: 'LambertAzimuthalEqualAreaProjection'
			}
		},
		time_interval: 'hourly',
		model_interval: 'hourly'
	}
];
