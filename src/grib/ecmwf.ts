/**
 * ECMWF's open data (`data.ecmwf.int`, mirrored on AWS as `ecmwf-forecasts`):
 * one GRIB2 file per time step with an `.index` file next to it, which holds
 * one JSON object per message,
 *
 *   {"domain": "g", "date": "20261209", "time": "0000", "expver": "0001",
 *    "class": "od", "type": "fc", "stream": "oper", "step": "3",
 *    "levtype": "pl", "levelist": "850", "param": "t",
 *    "_offset": 39646824, "_length": 260145}
 *
 * giving the message's parameter, level and byte range. The table below maps
 * Open-Meteo's variable names onto those parameters, with the units the
 * open-meteo downloader converts them to.
 */
import type { GribIndexRecord } from './grib-index';
import type { GribProduct, GribVariable } from './grib-product';

/**
 * The records of an ECMWF `.index` file. `name` is the parameter's short
 * name, `level` the level type followed by the level where there is one
 * (`sfc`, `pl 850`, `sol 1`), and `step` the forecast hour. Messages of
 * ensemble members are left out: a parameter would have one record per
 * member, and nothing here picks between them.
 */
export const parseEcmwfIndex = (text: string): GribIndexRecord[] => {
	const records: GribIndexRecord[] = [];
	for (const line of text.split('\n')) {
		if (!line.trim()) continue;
		let entry: Record<string, unknown>;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		const { _offset: offset, _length: length, param, levtype, levelist, step, number } = entry;
		if (!Number.isInteger(offset) || !Number.isInteger(length) || typeof param !== 'string') {
			continue;
		}
		if (number !== undefined) continue;
		records.push({
			offset: offset as number,
			end: (offset as number) + (length as number) - 1,
			name: param,
			level: levelist === undefined ? String(levtype) : `${levtype} ${levelist}`,
			step: String(step)
		});
	}
	return records;
};

const KELVIN: Pick<GribVariable, 'add'> = { add: -273.15 };
const PASCAL: Pick<GribVariable, 'multiply'> = { multiply: 0.01 };
const FRACTION: Pick<GribVariable, 'multiply'> = { multiply: 100 };

const SOIL_LAYERS = ['0_to_7cm', '7_to_28cm', '28_to_100cm', '100_to_255cm'];

const surface = (name: string, conversion: Partial<GribVariable> = {}): GribVariable => ({
	name,
	level: 'sfc',
	...conversion
});

const ECMWF_SURFACE_VARIABLES: Record<string, GribVariable> = {
	temperature_2m: surface('2t', KELVIN),
	dew_point_2m: surface('2d', KELVIN),
	surface_temperature: surface('skt', KELVIN),
	pressure_msl: surface('msl', PASCAL),
	surface_pressure: surface('sp', PASCAL),

	cloud_cover: surface('tcc', FRACTION),
	cloud_cover_low: surface('lcc', FRACTION),
	cloud_cover_mid: surface('mcc', FRACTION),
	cloud_cover_high: surface('hcc', FRACTION),

	wind_u_component_10m: surface('10u'),
	wind_v_component_10m: surface('10v'),
	wind_u_component_100m: surface('100u'),
	wind_v_component_100m: surface('100v'),
	wind_gusts_10m: surface('10fg'),

	// The rate at the valid time: kg/m²/s is mm/s. The sums since the start of
	// the run (`tp`, `cp`, `sf`) would need the file of the step before too
	precipitation: surface('tprate', { multiply: 3600 }),
	precipitation_type: surface('ptype'),
	// Metres of water to kg/m²
	snow_depth_water_equivalent: surface('sd', { multiply: 1000 }),

	...Object.fromEntries(
		SOIL_LAYERS.flatMap((suffix, i) => [
			[`soil_temperature_${suffix}`, { name: 'sot', level: `sol ${i + 1}`, ...KELVIN }],
			[`soil_moisture_${suffix}`, { name: 'vsw', level: `sol ${i + 1}` }]
		])
	),

	cape: surface('mucape'),
	total_column_integrated_water_vapour: surface('tcwv'),

	sea_level_height_msl: surface('zos'),
	sea_ice_thickness: surface('sithick'),
	ocean_u_current: surface('sve'),
	ocean_v_current: surface('svn')
};

/** Pressure-level fields: `<prefix>_<level>hPa` is `<name>` at `pl <level>`. */
const PRESSURE_LEVEL_FIELDS: Record<string, Pick<GribVariable, 'name' | 'add' | 'multiply'>> = {
	temperature: { name: 't', ...KELVIN },
	wind_u_component: { name: 'u' },
	wind_v_component: { name: 'v' },
	geopotential_height: { name: 'gh' },
	relative_humidity: { name: 'r' }
};

const PRESSURE_LEVEL_VARIABLE = /^(?<prefix>[a-z_]+?)_(?<level>\d+)hPa$/;

/** The GRIB record an Open-Meteo variable is read from, or undefined for one the open data has no record for. */
export const ecmwfGribVariable = (variable: string): GribVariable | undefined => {
	const stored = ECMWF_SURFACE_VARIABLES[variable];
	if (stored) return stored;
	const groups = variable.match(PRESSURE_LEVEL_VARIABLE)?.groups;
	if (!groups) return undefined;
	const field = PRESSURE_LEVEL_FIELDS[groups.prefix];
	return field && { ...field, level: `pl ${groups.level}` };
};

const PRESSURE_LEVEL_PREFIX = Object.fromEntries(
	Object.entries(PRESSURE_LEVEL_FIELDS).map(([prefix, field]) => [field.name, prefix])
);

/**
 * The Open-Meteo variable names an index has records for: what `stored` is
 * for the derivation rules, and what a UI can offer.
 */
export const ecmwfStoredVariables = (records: GribIndexRecord[]): Set<string> => {
	const present = new Set(records.map((record) => `${record.name}:${record.level}`));
	const stored = new Set<string>();
	for (const [variable, spec] of Object.entries(ECMWF_SURFACE_VARIABLES)) {
		if (present.has(`${spec.name}:${spec.level}`)) stored.add(variable);
	}
	for (const record of records) {
		const prefix = PRESSURE_LEVEL_PREFIX[record.name];
		const level = record.level.match(/^pl (\d+)$/)?.[1];
		if (prefix && level) stored.add(`${prefix}_${level}hPa`);
	}
	return stored;
};

export const ecmwfProduct: GribProduct = {
	name: 'ECMWF',
	// The open data is licensed CC BY 4.0, which asks for this credit
	attribution:
		'<a href="https://www.ecmwf.int/en/forecasts/datasets/open-data">© ECMWF</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>)',
	fileUrl: (indexUrl) => indexUrl.replace(/\.index$/, '.grib2'),
	parseIndex: parseEcmwfIndex,
	variable: ecmwfGribVariable,
	findRecord: (records, variable) =>
		records.find((record) => record.name === variable.name && record.level === variable.level),
	storedVariables: ecmwfStoredVariables,
	// One file holds every level of a time step
	companionIndexUrls: () => []
};
