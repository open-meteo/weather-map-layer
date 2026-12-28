import { defaultOmProtocolSettings } from '../om-protocol';
import { parseRequest } from '../utils/parse-request';
import { AddProtocolAction, RequestParameters } from 'maplibre-gl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	DimensionRange,
	Domain,
	OmProtocolSettings,
	ResolvedBreakpointColorScale,
	TileJSON
} from '../types';

const { mockReturnBuffer, mockReadVariableResult } = vi.hoisted(() => ({
	mockReturnBuffer: { value: new ArrayBuffer(16) },
	mockReadVariableResult: { value: null as { values: Float32Array; directions: undefined } | null }
}));

vi.mock('../om-file-reader', async () => {
	const actual = await vi.importActual('../om-file-reader');
	return {
		...actual,
		WeatherMapLayerFileReader: class {
			config = {};
			async readVariable(_url: string, _variable: string, ranges: DimensionRange[]) {
				if (mockReadVariableResult.value) {
					return mockReadVariableResult.value;
				}
				const totalValues =
					ranges?.reduce((acc, range) => acc * (range.end - range.start + 1), 1) || 0;
				return { values: new Float32Array(totalValues), directions: undefined };
			}
		}
	};
});

vi.mock('../worker-pool', () => ({
	WorkerPool: class {
		requestTile = vi.fn(() => Promise.resolve(mockReturnBuffer.value));
	}
}));

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	mockReturnBuffer.value = new ArrayBuffer(16);
	mockReadVariableResult.value = null;
});

afterEach(() => {
	vi.restoreAllMocks();
});

const createTestDomain = (value: string, grid = {}): Domain => ({
	value,
	label: `Test ${value}`,
	grid: {
		type: 'regular',
		nx: 10,
		ny: 20,
		lonMin: 0,
		latMin: 0,
		dx: 1,
		dy: 1,
		...grid
	},
	time_interval: 'hourly',
	model_interval: '3_hourly'
});

const createTestSettings = (overrides: Partial<OmProtocolSettings> = {}): OmProtocolSettings => ({
	...defaultOmProtocolSettings,
	...overrides
});

describe('Request Options', () => {
	describe('parseRequest', () => {
		it('resolves data identity and render options from URL', async () => {
			const domainOptions = [createTestDomain('domain1')];
			const settings = createTestSettings({ domainOptions });

			const url =
				'om://https://example.com/data_spatial/domain1/file.om?variable=temperature&dark=true&intervals=2';
			const { dataOptions, renderOptions } = parseRequest(url, settings);

			expect(dataOptions.domain.value).toBe('domain1');
			expect(dataOptions.variable).toBe('temperature');
			expect(renderOptions.intervals).toStrictEqual([2]);
		});

		it('passes the time step length of the URL on, when it is a positive number', () => {
			const settings = createTestSettings({ domainOptions: [createTestDomain('domain1')] });
			const base = 'om://https://example.com/data_spatial/domain1/file.om?variable=precipitation';

			expect(parseRequest(`${base}&delta_time_hours=3`, settings).dataOptions.deltaTimeHours).toBe(
				3
			);
			expect(
				parseRequest(`${base}&delta_time_hours=0.25`, settings).dataOptions.deltaTimeHours
			).toBe(0.25);
			for (const raw of ['', '0', '-3', 'abc']) {
				expect(
					parseRequest(`${base}&delta_time_hours=${raw}`, settings).dataOptions.deltaTimeHours
				).toBeUndefined();
			}
			expect(parseRequest(base, settings).dataOptions.deltaTimeHours).toBeUndefined();
		});

		it('draws barbs only for wind speeds, arrows otherwise', () => {
			const settings = createTestSettings({ domainOptions: [createTestDomain('domain1')] });
			const base =
				'om://https://example.com/data_spatial/domain1/file.om?arrows=true&arrow_style=barb';

			expect(
				parseRequest(`${base}&variable=wind_u_component_10m`, settings).renderOptions.arrowStyle
			).toBe('barb');
			expect(parseRequest(`${base}&variable=wave_height`, settings).renderOptions.arrowStyle).toBe(
				'arrow'
			);
			expect(
				parseRequest(`${base}&variable=ocean_u_current`, settings).renderOptions.arrowStyle
			).toBe('arrow');
		});

		it('can resolve domain from a variety of different urls', async () => {
			const domainOptions = [createTestDomain('domain1')];
			const settings = createTestSettings({ domainOptions });

			const url1 =
				'om://https://nested.subdomain.of.example.com/data_spatial/domain1/file.om?variable=temperature&dark=true&intervals=2';

			const url2 =
				'om://http:/nested.subdomain.of.example.com/data_spatial/domain1/file.om?variable=temperature&dark=true&intervals=2';

			const url3 =
				'om://https://example.com/nested/bucket/structure/data_spatial/domain1/file.om?variable=temperature&dark=true&intervals=2';

			for (const url of [url1, url2, url3]) {
				const { dataOptions, renderOptions } = parseRequest(url, settings);
				expect(dataOptions.domain.value).toBe('domain1');
				expect(dataOptions.variable).toBe('temperature');
				expect(renderOptions.intervals).toStrictEqual([2]);
			}
		});

		it('resolves domain from urls without a data_spatial prefix', async () => {
			const domainOptions = [createTestDomain('domain1')];
			const settings = createTestSettings({ domainOptions });

			const url1 =
				'om://https://example.com/domain1/2026/07/13/0600Z/2026-07-13T1300.om?variable=temperature&dark=true&intervals=2';

			const url2 =
				'om://https://example.com/nested/bucket/structure/domain1/2026/07/13/0600Z/2026-07-13T1300.om?variable=temperature&dark=true&intervals=2';

			// Bare .om file with neither a data_spatial prefix nor a model-run path.
			const url3 =
				'om://https://example.com/domain1/file.om?variable=temperature&dark=true&intervals=2';

			const url4 =
				'om://https://example.com/nested/bucket/structure/domain1/file.om?variable=temperature&dark=true&intervals=2';

			for (const url of [url1, url2, url3, url4]) {
				const { dataOptions, renderOptions } = parseRequest(url, settings);
				expect(dataOptions.domain.value).toBe('domain1');
				expect(dataOptions.variable).toBe('temperature');
				expect(renderOptions.intervals).toStrictEqual([2]);
			}
		});

		it('throws for invalid domain', async () => {
			const settings = createTestSettings({ domainOptions: [] });
			const url = 'om://https://example.com/data_spatial/unknown/file.om?variable=temp';

			expect(() => parseRequest(url, settings)).toThrow('Invalid domain');
		});

		it('takes the domain of a GRIB index URL from the query', async () => {
			const settings = createTestSettings({ domainOptions: [createTestDomain('ncep_gfs025')] });
			const url =
				'om://https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20261027/00/atmos/gfs.t00z.pgrb2.0p25.f003.idx?domain=ncep_gfs025&variable=temperature_2m';

			const { baseUrl, dataOptions, fileAndVariableKey } = parseRequest(url, settings);
			expect(baseUrl).toBe(
				'https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20261027/00/atmos/gfs.t00z.pgrb2.0p25.f003.idx'
			);
			expect(dataOptions.domain.value).toBe('ncep_gfs025');
			expect(fileAndVariableKey).toContain('domain=ncep_gfs025');
		});

		it('keeps the domain of the path, and rejects a domain parameter contradicting it', async () => {
			const settings = createTestSettings({
				domainOptions: [createTestDomain('domain1'), createTestDomain('domain2')]
			});
			const url = 'om://https://example.com/data_spatial/domain1/file.om?variable=temperature';

			expect(parseRequest(url + '&domain=domain1', settings).dataOptions.domain.value).toBe(
				'domain1'
			);
			expect(() => parseRequest(url + '&domain=domain2', settings)).toThrow(
				'domain1 in its path but domain2 in its domain parameter'
			);
		});

		it('throws for missing variable', async () => {
			const domainOptions = [createTestDomain('domain1')];
			const settings = createTestSettings({ domainOptions });
			const url = 'om://https://example.com/data_spatial/domain1/file.om';

			expect(() => parseRequest(url, settings)).toThrow('Variable is required but not defined');
		});

		it('parses render options with defaults', async () => {
			const domainOptions = [createTestDomain('domain1')];
			const settings = createTestSettings({ domainOptions });

			const url = 'om://https://example.com/data_spatial/domain1/file.om?variable=temp';
			const { renderOptions } = parseRequest(url, settings);

			const colorScale = renderOptions.colorScale as ResolvedBreakpointColorScale;

			expect(renderOptions.tileSize).toBe(512);
			expect(renderOptions.drawGrid).toBe(false);
			expect(renderOptions.drawArrows).toBe(false);
			expect(renderOptions.drawContours).toBe(false);
			expect(renderOptions.intervals).toStrictEqual(colorScale.breakpoints);
		});

		it('parses custom render options', async () => {
			const domainOptions = [createTestDomain('domain1')];
			const settings = createTestSettings({ domainOptions });

			const url =
				'om://https://example.com/data_spatial/domain1/file.om?variable=temp&tile_size=1024&grid=true&arrows=true&contours=true';
			const { renderOptions } = parseRequest(url, settings);

			expect(renderOptions.tileSize).toBe(1024);
			expect(renderOptions.drawGrid).toBe(true);
			expect(renderOptions.drawArrows).toBe(true);
			expect(renderOptions.drawContours).toBe(true);
		});

		it('throws for invalid tile size', async () => {
			const domainOptions = [createTestDomain('domain1')];
			const settings = createTestSettings({ domainOptions });

			const url =
				'om://https://example.com/data_spatial/domain1/file.om?variable=temp&tile_size=999';

			expect(() => parseRequest(url, settings)).toThrow('Invalid tile size');
		});

		it('resolves clipping options and caches by reference', () => {
			const domainOptions = [createTestDomain('domain1')];
			const clippingOptions = {
				bounds: [-10, -10, 10, 10] as [number, number, number, number]
			};
			const settings = createTestSettings({ domainOptions, clippingOptions });
			const url = 'om://https://example.com/data_spatial/domain1/file.om?variable=temp';

			const result1 = parseRequest(url, settings);
			const result2 = parseRequest(url, settings);

			// Same reference for clippingOptions means cached result is reused
			expect(result1.clippingOptions).toBeDefined();
			expect(result1.clippingOptions).toBe(result2.clippingOptions);
			expect(result1.clippingOptions!.bounds).toBeDefined();
		});

		it('returns undefined clippingOptions when none provided', () => {
			const domainOptions = [createTestDomain('domain1')];
			const settings = createTestSettings({ domainOptions });
			const url = 'om://https://example.com/data_spatial/domain1/file.om?variable=temp';

			const result = parseRequest(url, settings);
			expect(result.clippingOptions).toBeUndefined();
		});
	});

	describe('custom resolver', () => {
		it('allows custom request resolver', async () => {
			const { omProtocol } = await import('../om-protocol');

			const customResolver = vi.fn().mockReturnValue({
				dataOptions: {
					domain: createTestDomain('custom_domain'),
					variable: { value: 'custom_var' },
					ranges: [
						{ start: 0, end: 10 },
						{ start: 0, end: 10 }
					]
				},
				renderOptions: {
					dark: true,
					tileSize: 512,
					makeGrid: false,
					makeArrows: false,
					makeContours: false,
					interval: [2],
					colorScale: {
						min: 0,
						max: 100,
						colors: [],
						unit: 'C'
					}
				}
			});

			const settings = createTestSettings({ resolveRequest: customResolver });

			const params: RequestParameters = {
				url: 'om://https://example.com/data_spatial/custom_domain/file.om?variable=custom_var/0/0/0',
				type: 'arrayBuffer'
			};

			await omProtocol(params, new AbortController(), settings);

			expect(customResolver).toHaveBeenCalled();
		});
	});
});

describe('omProtocol', () => {
	describe('TileJSON requests', () => {
		it('returns tilejson with correct tiles URL', async () => {
			const { omProtocol } = await import('../om-protocol');
			const params: RequestParameters = {
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m',
				type: 'json'
			};
			const result = await omProtocol(params, new AbortController(), defaultOmProtocolSettings);
			const resultData = result.data as TileJSON;

			expect(resultData.tilejson).toBe('3.0.0');
			expect(resultData.tiles[0]).toBe(params.url + '/{z}/{x}/{y}');
			expect(resultData.attribution).toContain('Open-Meteo');
			expect(resultData.minzoom).toBe(0);
			expect(resultData.maxzoom).toBe(12);
			expect(resultData.bounds).toBeDefined();
		});

		it('returns correct bounds for domain grid', async () => {
			const { omProtocol } = await import('../om-protocol');
			const params: RequestParameters = {
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m',
				type: 'json'
			};
			const result = await omProtocol(params, new AbortController(), defaultOmProtocolSettings);
			const resultData = result.data as TileJSON;

			// GFS 0.25° global bounds
			expect(resultData.bounds).toEqual([-180, -90, 180, 90.25]);
		});

		it('clips the bounds to clippingOptions', async () => {
			const { omProtocol } = await import('../om-protocol');
			const settings = createTestSettings({ clippingOptions: { bounds: [-5, -5, 5, 5] } });
			const params: RequestParameters = {
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m',
				type: 'json'
			};
			const result = await omProtocol(params, new AbortController(), settings);
			const [lonMin, latMin, lonMax, latMax] = (result.data as TileJSON).bounds!;

			expect(lonMin).toBeGreaterThanOrEqual(-5);
			expect(latMin).toBeGreaterThanOrEqual(-5);
			expect(lonMax).toBeLessThanOrEqual(5);
			expect(latMax).toBeLessThanOrEqual(5);
		});
	});

	describe('tile requests', () => {
		it('early return for vector requests', async () => {
			const { omProtocol } = await import('../om-protocol');

			const params: RequestParameters = {
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m/0/0/0',
				type: 'arrayBuffer'
			};
			const result = await omProtocol(params, new AbortController(), defaultOmProtocolSettings);

			expect(result.data).toBeInstanceOf(ArrayBuffer);
			expect(result.data as ArrayBuffer).toEqual(new ArrayBuffer(0));
		});

		it('throws for tile request without coordinates', async () => {
			const { omProtocol } = await import('../om-protocol');

			const params: RequestParameters = {
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m',
				type: 'arrayBuffer'
			};

			await expect(
				omProtocol(params, new AbortController(), defaultOmProtocolSettings)
			).rejects.toThrow('Tile coordinates required');
		});

		it('throws for an unsupported request type', async () => {
			const { omProtocol } = await import('../om-protocol');

			const params = {
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m/0/0/0',
				type: 'vector' as RequestParameters['type']
			};

			await expect(
				omProtocol(params, new AbortController(), defaultOmProtocolSettings)
			).rejects.toThrow("Unsupported request type 'vector'");
		});

		it('returns an empty tile when the signal is already aborted', async () => {
			const { omProtocol } = await import('../om-protocol');

			const params: RequestParameters = {
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m/0/0/0',
				type: 'arrayBuffer'
			};
			const abortController = new AbortController();
			abortController.abort();
			const result = await omProtocol(params, abortController, defaultOmProtocolSettings);

			expect(result.data).toBeInstanceOf(ArrayBuffer);
			expect((result.data as ArrayBuffer).byteLength).toBe(0);
		});

		it('fits the MapLibre protocol handler type', async () => {
			const { omProtocol } = await import('../om-protocol');

			// Checked at compile time: `AddProtocolAction` excludes `null` payloads
			// since MapLibre 6.11.
			const handler: AddProtocolAction = (params, abortController) =>
				omProtocol(params, abortController, defaultOmProtocolSettings);

			expect(handler).toBeTypeOf('function');
		});

		it('calls postReadCallback after data is loaded', async () => {
			const { omProtocol } = await import('../om-protocol');

			const postReadCallback = vi.fn();
			const settings = createTestSettings({ postReadCallback });

			const params: RequestParameters = {
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m/0/0/0',
				type: 'arrayBuffer'
			};

			await omProtocol(params, new AbortController(), settings);

			expect(postReadCallback).toHaveBeenCalledTimes(1);
			expect(postReadCallback).toHaveBeenCalledWith(
				expect.anything(), // omFileReader
				expect.objectContaining({ values: expect.any(Float32Array) }), // data
				expect.objectContaining({
					omFileUrl: expect.stringContaining('data-spatial.open-meteo.com')
				})
			);
		});
	});
});

describe('getCellFromLatLong', () => {
	it('draws the cell on the world copy of the queried longitude', async () => {
		const { omProtocol } = await import('../om-protocol');
		const { getCellFromLatLong } = await import('../om-protocol-state');

		const url =
			'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m/0/0/0';
		await omProtocol(
			{ url, type: 'arrayBuffer' },
			new AbortController(),
			defaultOmProtocolSettings
		);

		// Lon 181 is lon -179 one turn east
		const cell = await getCellFromLatLong(0, -179, url);
		const eastCopy = await getCellFromLatLong(0, 181, url);
		expect(cell).toBeDefined();
		expect(eastCopy).toEqual(cell?.map(([lon, lat]) => [lon + 360, lat]));
		const lons = eastCopy?.map(([lon]) => lon) ?? [];
		expect(Math.min(...lons)).toBeLessThan(181);
		expect(Math.max(...lons)).toBeGreaterThan(181);
	});
});

describe('getValueFromLatLong', () => {
	it('returns interpolated value from loaded state', async () => {
		const { omProtocol } = await import('../om-protocol');
		const { getValueFromLatLong } = await import('../om-protocol-state');

		// First load data via tile request
		const url =
			'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m/0/0/0';
		await omProtocol(
			{ url, type: 'arrayBuffer' },
			new AbortController(),
			defaultOmProtocolSettings
		);

		// Then query value
		const result = await getValueFromLatLong(0, 0, url);

		expect(result.value).toBe(0); // Mock returns zeros
	});

	it('throws when protocol not initialized', async () => {
		const { getValueFromLatLong } = await import('../om-protocol-state');

		await expect(
			getValueFromLatLong(
				0,
				0,
				'om://https://example.com/data_spatial/ncep_gfs025/file.om?variable=temp'
			)
		).rejects.toThrow('OmProtocolInstance is not initialized');
	});

	it('throws when state not found', async () => {
		const { omProtocol } = await import('../om-protocol');
		const { getValueFromLatLong } = await import('../om-protocol-state');

		// Initialize protocol with one URL
		await omProtocol(
			{
				url: 'om://https://data-spatial.open-meteo.com/data_spatial/ncep_gfs025/2025/10/27/1200Z/2025-10-27T1200.om?variable=temperature_2m/0/0/0',
				type: 'arrayBuffer'
			},
			new AbortController(),
			defaultOmProtocolSettings
		);

		// Query with different URL
		await expect(
			getValueFromLatLong(
				0,
				0,
				'om://https://example.com/data_spatial/ncep_gfs025/other.om?variable=other'
			)
		).rejects.toThrow('State not found');
	});
});
