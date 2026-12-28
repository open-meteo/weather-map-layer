import {
	getBaseLayer,
	getConcreteDomainValue,
	isSeamlessDomain,
	resolveConcreteDomain,
	selectSeamlessLayers
} from '../domain-helpers';
import { domainOptions } from '../domains';
import { normalizeUrl, parseLeadTimeHours, replaceUrlDomain } from '../utils/parse-url';
import { describe, expect, it, vi } from 'vitest';

import type { SeamlessDomain } from '../types';

const seamless = domainOptions.find((d) => d.value === 'meteofrance_seamless') as SeamlessDomain;
const layerValues = (filter: Parameters<typeof selectSeamlessLayers>[2]) =>
	selectSeamlessLayers(seamless, domainOptions, filter).map(({ domain }) => domain.value);

describe('domain helpers', () => {
	it('tells composites apart from concrete domains', () => {
		expect(isSeamlessDomain(seamless)).toBe(true);
		expect(
			isSeamlessDomain(domainOptions.find((d) => d.value === 'meteofrance_arpege_world025')!)
		).toBe(false);
	});

	it('a composite is represented by its base layer, a domain by itself', () => {
		expect(getBaseLayer(seamless).domainValue).toBe('meteofrance_arpege_world025');
		expect(getConcreteDomainValue(seamless)).toBe('meteofrance_arpege_world025');
		const d2 = domainOptions.find((d) => d.value === 'meteofrance_arome_france0025')!;
		expect(getConcreteDomainValue(d2)).toBe('meteofrance_arome_france0025');
	});

	it('a composite shares the grid and cadence of its base layer', () => {
		for (const composite of domainOptions.filter(isSeamlessDomain)) {
			const base = resolveConcreteDomain(getConcreteDomainValue(composite), domainOptions);
			expect(composite.grid).toBe(base?.grid);
			expect(composite.time_interval).toBe(base?.time_interval);
			expect(composite.model_interval).toBe(base?.model_interval);
		}
	});

	it('every layer of every composite names a concrete domain, finest-first, ending at zoom 0', () => {
		for (const composite of domainOptions.filter(isSeamlessDomain)) {
			const resolved = selectSeamlessLayers(composite, domainOptions).map(({ layer }) => layer);
			expect(resolved).toEqual(composite.layers);
			const zooms = composite.layers.map((layer) => layer.minZoom);
			expect(zooms).toEqual([...zooms].sort((a, b) => b - a));
			expect(zooms[zooms.length - 1]).toBe(0);
		}
	});
});

describe('selectSeamlessLayers', () => {
	it('returns every layer, finest-first, without a filter', () => {
		expect(layerValues({})).toEqual([
			'meteofrance_arome_france0025',
			'meteofrance_arpege_europe',
			'meteofrance_arpege_world025'
		]);
	});

	it('leaves out layers above the zoom', () => {
		expect(layerValues({ zoom: 2 })).toEqual([
			'meteofrance_arpege_europe',
			'meteofrance_arpege_world025'
		]);
		expect(layerValues({ zoom: 0 })).toEqual(['meteofrance_arpege_world025']);
	});

	it('leaves out finer layers outside the viewport, never the base one', () => {
		expect(layerValues({ viewportBounds: [-120, 30, -100, 45] })).toEqual([
			'meteofrance_arpege_world025'
		]);
		expect(layerValues({ viewportBounds: [5, 47, 15, 55] })).toEqual([
			'meteofrance_arome_france0025',
			'meteofrance_arpege_europe',
			'meteofrance_arpege_world025'
		]);
	});

	it('gates a native layer on the extent it declares, without its centres file', () => {
		const icon = domainOptions.find((d) => d.value === 'dwd_icon_seamless') as SeamlessDomain;
		const layers = (viewportBounds: [number, number, number, number]) =>
			selectSeamlessLayers(icon, domainOptions, { viewportBounds }).map(
				({ domain }) => domain.value
			);
		expect(layers([-120, 30, -100, 45])).toEqual(['dwd_icon_global_native']);
		// West of ICON-D2, inside ICON-EU
		expect(layers([-20, 36, -8, 44])).toEqual(['dwd_icon_eu_native', 'dwd_icon_global_native']);
		expect(layers([5, 47, 15, 55])).toEqual([
			'dwd_icon_d2_native',
			'dwd_icon_eu_native',
			'dwd_icon_global_native'
		]);
	});

	it('leaves out layers past their forecast horizon', () => {
		expect(layerValues({ leadTimeHours: 50 })).toEqual([
			'meteofrance_arome_france0025',
			'meteofrance_arpege_europe',
			'meteofrance_arpege_world025'
		]);
		expect(layerValues({ leadTimeHours: 52 })).toEqual([
			'meteofrance_arpege_europe',
			'meteofrance_arpege_world025'
		]);
		expect(layerValues({ leadTimeHours: 103 })).toEqual(['meteofrance_arpege_world025']);
	});
});

describe('url helpers', () => {
	const url =
		'https://example.com/data_spatial/meteofrance_seamless/2025/01/01/0600Z/2025-01-03T0600.om?variable=temperature_2m';

	it('replaceUrlDomain swaps the domain segment wherever the path puts it', () => {
		expect(replaceUrlDomain(url, 'meteofrance_seamless', 'meteofrance_arome_france0025')).toBe(
			'https://example.com/data_spatial/meteofrance_arome_france0025/2025/01/01/0600Z/2025-01-03T0600.om?variable=temperature_2m'
		);
		// Without a data_spatial prefix, for a bare file and for metadata.
		expect(
			replaceUrlDomain(
				'https://example.com/meteofrance_seamless/2025/01/01/0600Z/2025-01-03T0600.om',
				'meteofrance_seamless',
				'meteofrance_arpege_world025'
			)
		).toBe('https://example.com/meteofrance_arpege_world025/2025/01/01/0600Z/2025-01-03T0600.om');
		expect(
			replaceUrlDomain(
				'https://example.com/meteofrance_seamless/file.om',
				'meteofrance_seamless',
				'meteofrance_arpege_world025'
			)
		).toBe('https://example.com/meteofrance_arpege_world025/file.om');
		expect(
			replaceUrlDomain(
				'https://example.com/meteofrance_seamless/latest.json',
				'meteofrance_seamless',
				'meteofrance_arpege_world025'
			)
		).toBe('https://example.com/meteofrance_arpege_world025/latest.json');
		// Another domain's URL is left alone.
		expect(
			replaceUrlDomain(
				'https://example.com/meteofrance_arpege_world025/file.om',
				'meteofrance_seamless',
				'meteofrance_arome_france0025'
			)
		).toBe('https://example.com/meteofrance_arpege_world025/file.om');
	});

	it('parseLeadTimeHours reads run and valid time from the path', () => {
		expect(parseLeadTimeHours(url)).toBe(48);
		expect(
			parseLeadTimeHours('https://example.com/data_spatial/meteofrance_arpege_world025/latest.json')
		).toBeUndefined();
	});

	it('normalizeUrl resolves a composite {meta}.json through its base layer', async () => {
		const fetched: string[] = [];
		vi.stubGlobal('fetch', async (url: string) => {
			fetched.push(url);
			return {
				ok: true,
				json: async () => ({
					reference_time: '2025-01-01T00:00:00Z',
					valid_times: ['2025-01-01T00:00Z']
				})
			};
		});
		try {
			const resolved = await normalizeUrl(
				'om://https://example.com/data_spatial/meteofrance_seamless/latest.json?variable=temperature_2m',
				domainOptions
			);
			// The server only knows concrete domains, but the resolved URL keeps the
			// composite so the protocol can fan it out per layer.
			expect(fetched).toEqual([
				'https://example.com/data_spatial/meteofrance_arpege_world025/latest.json'
			]);
			expect(resolved).toContain('/meteofrance_seamless/2025/01/01/0000Z/2025-01-01T0000.om');
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
