import { color } from 'd3-color';
import { interpolateHsl } from 'd3-interpolate';
import { writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

type RGBA = [number, number, number, number];
type RGB = [number, number, number];

// A color segment defines colors over a value range
interface ColorSegment {
	range: [number, number]; // [start, end] values
	colors: string[]; // colors to interpolate between
}

// Color segments can be a single array (same for both modes) or separate light/dark
type ColorSegmentsDefinition = ColorSegment[] | { light: ColorSegment[]; dark: ColorSegment[] };

// An opacity segment defines opacity over a value range
interface OpacitySegment {
	range: [number, number];
	opacity: [number, number]; // [start, end] opacity values
	easing?: 'linear' | 'power' | 'power-inverse'; // how to interpolate
	exponent?: number; // for power easing
}

// Opacity segments can also be mode-specific
type OpacitySegmentsDefinition =
	OpacitySegment[] | { light: OpacitySegment[]; dark: OpacitySegment[] };

interface ColorScaleDefinition {
	unit: string;
	breakpoints: number[];
	colorSegments: ColorSegmentsDefinition;
	opacitySegments?: OpacitySegmentsDefinition;
}

// Interpolate a color at a specific position within a segment
function interpolateColorAt(segment: ColorSegment, value: number): RGB {
	const { range, colors } = segment;
	const t = Math.max(0, Math.min(1, (value - range[0]) / (range[1] - range[0])));

	// If only 2 colors, simple interpolation
	if (colors.length === 2) {
		const interpolate = interpolateHsl(colors[0], colors[1]);
		const c = color(interpolate(t))!.rgb();
		return [Math.round(c.r), Math.round(c.g), Math.round(c.b)];
	}

	// Multiple colors: find which sub-segment we're in
	const segments = colors.length - 1;
	const segmentSize = 1 / segments;
	const segmentIndex = Math.min(Math.floor(t / segmentSize), segments - 1);
	const segmentT = (t - segmentIndex * segmentSize) / segmentSize;

	const interpolate = interpolateHsl(colors[segmentIndex], colors[segmentIndex + 1]);
	const c = color(interpolate(segmentT))!.rgb();
	return [Math.round(c.r), Math.round(c.g), Math.round(c.b)];
}

// Interpolate opacity at a specific position within a segment
function interpolateOpacityAt(segment: OpacitySegment, value: number): number {
	const { range, opacity, easing = 'linear', exponent = 2 } = segment;
	let t = Math.max(0, Math.min(1, (value - range[0]) / (range[1] - range[0])));

	// Apply easing
	switch (easing) {
		case 'power':
			t = Math.pow(t, exponent);
			break;
		case 'power-inverse':
			t = 1 - Math.pow(1 - t, exponent);
			break;
		case 'linear':
		default:
			break;
	}

	return opacity[0] + t * (opacity[1] - opacity[0]);
}

// Find the color at a given value by finding the appropriate segment
function getColorAt(colorSegments: ColorSegment[], value: number): RGB {
	// Find the segment that contains this value
	for (const segment of colorSegments) {
		if (value >= segment.range[0] && value < segment.range[1]) {
			return interpolateColorAt(segment, value);
		}
	}
	// If value is below all segments, use first segment's start
	if (value < colorSegments[0].range[0]) {
		return interpolateColorAt(colorSegments[0], colorSegments[0].range[0]);
	}
	// If value is above all segments, use last segment's end
	const lastSegment = colorSegments[colorSegments.length - 1];
	return interpolateColorAt(lastSegment, lastSegment.range[1]);
}

// Find the opacity at a given value by finding the appropriate segment
function getOpacityAt(opacitySegments: OpacitySegment[] | null, value: number): number {
	if (!opacitySegments) return 1;
	// Find the segment that contains this value
	for (const segment of opacitySegments) {
		if (value >= segment.range[0] && value <= segment.range[1]) {
			return interpolateOpacityAt(segment, value);
		}
	}
	// If value is below all segments, use first segment's start opacity
	if (value < opacitySegments[0].range[0]) {
		return opacitySegments[0].opacity[0];
	}
	// If value is above all segments, use last segment's end opacity
	const lastSegment = opacitySegments[opacitySegments.length - 1];
	return lastSegment.opacity[1];
}

// Check if color segments have light/dark variants
function hasColorVariants(
	segments: ColorSegmentsDefinition
): segments is { light: ColorSegment[]; dark: ColorSegment[] } {
	return !Array.isArray(segments) && 'light' in segments && 'dark' in segments;
}

// Check if opacity segments have light/dark variants
function hasOpacityVariants(
	segments?: OpacitySegmentsDefinition
): segments is { light: OpacitySegment[]; dark: OpacitySegment[] } {
	if (!segments) return false;
	return !Array.isArray(segments) && 'light' in segments && 'dark' in segments;
}

// Get color segments for a specific mode
function getColorSegments(
	segments: ColorSegmentsDefinition,
	mode: 'light' | 'dark'
): ColorSegment[] {
	if (hasColorVariants(segments)) {
		return segments[mode];
	}
	return segments;
}

// Get opacity segments for a specific mode
function getOpacitySegments(
	mode: 'light' | 'dark',
	segments?: OpacitySegmentsDefinition
): OpacitySegment[] | null {
	if (!segments) return null;
	if (hasOpacityVariants(segments)) {
		return segments[mode];
	}
	return segments;
}

// Generate RGBA colors at each breakpoint for a specific mode
function generateColorsAtBreakpoints(
	definition: ColorScaleDefinition,
	mode: 'light' | 'dark'
): RGBA[] {
	const { breakpoints, colorSegments, opacitySegments } = definition;
	const colorSegs = getColorSegments(colorSegments, mode);
	const opacitySegs = getOpacitySegments(mode, opacitySegments);

	return breakpoints.map((value) => {
		const rgb = getColorAt(colorSegs, value);
		const opacity = getOpacityAt(opacitySegs, value);
		return [rgb[0], rgb[1], rgb[2], Number(opacity.toFixed(3))];
	});
}

// Check if a definition needs separate light/dark outputs
function needsVariants(definition: ColorScaleDefinition): boolean {
	return (
		hasColorVariants(definition.colorSegments) || hasOpacityVariants(definition.opacitySegments)
	);
}

// Color scale definitions
const colorScaleDefinitions: Record<string, ColorScaleDefinition> = {
	air_quality: {
		unit: 'µg/m³',
		breakpoints: [0, 1, 2, 3, 4, 5, 6],
		colorSegments: [
			{ range: [0, 1], colors: ['#50f0e6', '#50f0e6'] },
			{ range: [1, 2], colors: ['#50f0e6', '#50ccaa'] },
			{ range: [2, 3], colors: ['#50ccaa', '#f0e641'] },
			{ range: [3, 4], colors: ['#f0e641', '#ff5050'] },
			{ range: [4, 5], colors: ['#ff5050', '#960032'] },
			{ range: [5, 6], colors: ['#960032', '#7d2181'] },
		],
		//opacitySegments: [{ range: [0, 0.8], opacity: [0, 1], easing: 'linear' }]
	},
	albedo: {
		unit: '%',
		breakpoints: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90],
		colorSegments: [
			{ range: [0, 10], colors: ['#add8e6', '#004011'] },
			{ range: [10, 25], colors: ['#004011', '#937350'] },
			{ range: [25, 100], colors: ['#937350', '#ffffff'] }
		]
	},
	// Feels-like temperature: the hues of `temperature`, so both read alike,
	// with the bands tightened to the range a body notices.
	apparent_temperature: {
		unit: '°C',
		breakpoints: [
			-50, -40, -30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 28, 32, 36, 40, 45, 50
		],
		colorSegments: [
			{ range: [-50, -25], colors: ['#ef07ef', '#0034ff'] },
			{ range: [-25, 0], colors: ['#0034ff', '#A4DAF5'] },
			{ range: [0, 15], colors: ['#72E8A5', 'green'] },
			{ range: [15, 25], colors: ['green', 'yellow'] },
			{ range: [25, 32], colors: ['yellow', 'orange'] },
			{ range: [32, 42], colors: ['orange', 'red'] },
			{ range: [42, 50], colors: ['red', '#93001a'] }
		],
		opacitySegments: [{ range: [-50, 50], opacity: [1, 1], easing: 'linear' }]
	},
	cape: {
		unit: 'J/kg',
		breakpoints: [0, 50, 150, 250, 500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 4000],
		colorSegments: [
			{ range: [0, 2000], colors: ['#008000', '#ffff00', '#ffa500'] },
			{ range: [2000, 4000], colors: ['#ffa500', '#ff0000'] }
		],
		opacitySegments: [{ range: [0, 500], opacity: [0, 1], easing: 'linear' }]
	},
	cloud_cover: {
		unit: '%',
		breakpoints: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90],
		colorSegments: {
			light: [{ range: [0, 100], colors: ['#ffffff', '#f1f5f9', '#d1d5db', '#9ca3af', '#4b5563'] }],
			dark: [{ range: [0, 100], colors: ['#0b1220', '#4b5563', '#9ca3af', '#d1d5db', '#f1f5f9'] }]
		},
		opacitySegments: [
			{ range: [0, 20], opacity: [0, 0.4], easing: 'power', exponent: 1.5 },
			{ range: [20, 100], opacity: [0.4, 1], easing: 'linear' }
		]
	},
	// Cloud levels are tinted blue/green/red by height, so a chart stacking all
	// three stays readable. Same breakpoints and opacity ramp as cloud_cover:
	// only the hue differs. In light mode coverage darkens the tint; in dark
	// mode it brightens it, but stops at a saturated mid tone rather than
	// running up into white, where the three levels would be hard to tell
	// apart and dense cloud would read as a grey veil.
	cloud_cover_high: {
		unit: '%',
		breakpoints: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90],
		colorSegments: {
			light: [{ range: [0, 100], colors: ['#ffffff', '#dbeafe', '#93c5fd', '#3b82f6', '#1e3a8a'] }],
			dark: [{ range: [0, 100], colors: ['#0b1220', '#1e3a8a', '#2563eb', '#3b82f6', '#60a5fa'] }]
		},
		opacitySegments: [
			{ range: [0, 20], opacity: [0, 0.4], easing: 'power', exponent: 1.5 },
			{ range: [20, 100], opacity: [0.4, 1], easing: 'linear' }
		]
	},
	cloud_cover_mid: {
		unit: '%',
		breakpoints: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90],
		colorSegments: {
			light: [{ range: [0, 100], colors: ['#ffffff', '#dcfce7', '#86efac', '#22c55e', '#166534'] }],
			dark: [{ range: [0, 100], colors: ['#0b1a12', '#14532d', '#16a34a', '#22c55e', '#4ade80'] }]
		},
		opacitySegments: [
			{ range: [0, 20], opacity: [0, 0.4], easing: 'power', exponent: 1.5 },
			{ range: [20, 100], opacity: [0.4, 1], easing: 'linear' }
		]
	},
	cloud_cover_low: {
		unit: '%',
		breakpoints: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90],
		colorSegments: {
			light: [{ range: [0, 100], colors: ['#ffffff', '#fee2e2', '#fca5a5', '#ef4444', '#991b1b'] }],
			dark: [{ range: [0, 100], colors: ['#1a0b0b', '#7f1d1d', '#dc2626', '#ef4444', '#f87171'] }]
		},
		opacitySegments: [
			{ range: [0, 20], opacity: [0, 0.4], easing: 'power', exponent: 1.5 },
			{ range: [20, 100], opacity: [0.4, 1], easing: 'linear' }
		]
	},
	convective_inhibition: {
		unit: 'J/kg',
		breakpoints: [0, 25, 50, 100, 150, 200, 300, 400, 500],
		colorSegments: [
			{ range: [0, 100], colors: ['#ffffff', '#800080', '#40e0d0'] },
			{ range: [100, 300], colors: ['#40e0d0', '#008000', '#ffa500'] },
			{ range: [300, 500], colors: ['#ffa500', '#ff0000', '#f5f5dc'] }
		],
		opacitySegments: [{ range: [0, 500], opacity: [0.5, 1], easing: 'linear' }]
	},
	convective_cloud_top: {
		unit: 'm',
		breakpoints: [0, 500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6200],
		colorSegments: [
			{ range: [0, 6200], colors: ['#c0392b', '#d35400', '#f1c40f', '#16a085', '#2980b9'] }
		],
		opacitySegments: [
			{ range: [0, 1000], opacity: [0, 0.3], easing: 'linear' },
			{ range: [1000, 3000], opacity: [0.3, 0.6], easing: 'linear' },
			{ range: [3000, 6200], opacity: [0.6, 1], easing: 'linear' }
		]
	},
	geopotential_height: {
		unit: 'm',
		breakpoints: [4600, 4800, 5000, 5100, 5200, 5300, 5400, 5500, 5600, 5800, 6000],
		colorSegments: [
			{
				range: [4600, 6000],
				colors: ['#2E8B7A', '#5A3E8A', '#003366', '#006400', '#B5A000', '#550000']
			}
		],
		opacitySegments: [{ range: [4600, 6000], opacity: [0.7, 0.7], easing: 'linear' }]
	},
	// Lifted Index (dimensionless atmospheric stability): negative values mean
	// instability and thunderstorm potential, ramping from green/yellow near 0
	// to red/purple below -6. Stable values (>= 0) are fully transparent.
	lifted_index: {
		unit: '',
		breakpoints: [-10, -8, -6, -4, -2, -1, 0],
		colorSegments: [
			{ range: [-10, -6], colors: ['#800080', '#ff0000'] },
			{ range: [-6, -2], colors: ['#ff0000', '#ffa500', '#ffff00'] },
			{ range: [-2, 4], colors: ['#ffff00', '#008000', '#72e8a5'] }
		],
		opacitySegments: [
			{ range: [-10, -8], opacity: [1, 0.92], easing: 'linear' },
			{ range: [-8, -6], opacity: [0.92, 0.6], easing: 'linear' },
			{ range: [-6, -2], opacity: [0.6, 0.2], easing: 'linear' },
			{ range: [-2, 0], opacity: [0.2, 0], easing: 'linear' }
		]
	},
	// Ocean surface currents: most open-ocean flow sits below 0.3 m/s, the
	// western boundary currents (Gulf Stream, Kuroshio, Agulhas) reach ~2-2.5.
	// The wind ramp's colour language, compressed onto that range, with fine
	// steps in the crowded low band and near-transparent still water.
	ocean_current: {
		unit: 'm/s',
		breakpoints: [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.7, 1, 1.25, 1.5, 2, 2.5],
		colorSegments: [
			{ range: [0, 0.5], colors: ['steelblue', 'green'] },
			{ range: [0.5, 1.5], colors: ['green', 'orange'] },
			{ range: [1.5, 2.5], colors: ['orange', '#ff0000'] }
		],
		opacitySegments: [
			{ range: [0, 0.05], opacity: [0, 0.15], easing: 'linear' },
			{ range: [0.05, 0.4], opacity: [0.15, 1], easing: 'linear' },
			{ range: [0.4, 2.5], opacity: [1, 1], easing: 'linear' }
		]
	},
	precipitation: {
		unit: 'mm/h',
		breakpoints: [0.01, 0.055, 0.2, 1, 2, 3, 4.5, 6, 8, 10, 12, 16, 20, 25, 30],
		colorSegments: [
			{ range: [0, 0.04], colors: ['#ffffff', '#87CEFA'] },
			{ range: [0.04, 1], colors: ['#87CEFA', 'blue'] },
			{ range: [1, 2], colors: ['blue', '#0A940A'] },
			{ range: [2, 5], colors: ['#0A940A', 'yellow'] },
			{ range: [5, 20], colors: ['yellow', 'red'] }
		],
		opacitySegments: [
			{ range: [0, 0.01], opacity: [0, 0], easing: 'linear' },
			{ range: [0, 0.055], opacity: [0, 0.4], easing: 'linear' },
			{ range: [0.055, 0.1], opacity: [0.4, 0.6], easing: 'linear' },
			{ range: [0.1, 5], opacity: [0.6, 0.8], easing: 'linear' },
			{ range: [5, 20], opacity: [0.8, 1], easing: 'power-inverse', exponent: 2 }
		]
	},
	precipitation_probability: {
		unit: '%',
		breakpoints: [0.1, 0.2, 0.3, 0.6, 1, 3, 6, 9, 15, 22, 30, 45, 60, 75, 100],
		colorSegments: [
			{ range: [0, 0.5], colors: ['#000000', '#87CEFA'] },
			{ range: [0.5, 10], colors: ['#87CEFA', '#5b95e6'] },
			{ range: [10, 33], colors: ['#5b95e6', '#FFDD00'] },
			{ range: [33, 100], colors: ['#FFDD00', '#ff0000'] }
		],
		opacitySegments: [
			{ range: [0, 1], opacity: [0, 0.2], easing: 'linear' },
			{ range: [1, 3], opacity: [0.2, 0.3], easing: 'linear' },
			{ range: [3, 10], opacity: [0.3, 0.5], easing: 'linear' },
			{ range: [10, 25], opacity: [0.5, 0.8], easing: 'linear' },
			{ range: [10, 100], opacity: [0.6, 1], easing: 'power-inverse', exponent: 2 }
		]
	},
	pressure: {
		unit: 'hPa',
		breakpoints: [
			940, 950, 960, 970, 980, 986, 990, 996, 1000, 1006, 1010, 1016, 1020, 1026, 1030, 1040, 1050,
			1060
		],
		colorSegments: [
			{ range: [940, 1010], colors: ['#4444ff', '#ffffff'] },
			{ range: [1010, 1060], colors: ['#ffffff', '#ff4444'] }
		],
		opacitySegments: [{ range: [950, 1050], opacity: [1, 1], easing: 'linear' }]
	},
	relative: {
		unit: '%',
		breakpoints: [0, 10, 20, 30, 40, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95],
		colorSegments: [
			{
				range: [0, 50],
				colors: ['green', 'green']
			},
			{
				range: [50, 100],
				colors: ['green', 'blue']
			}
		],
		opacitySegments: [
			{ range: [0, 50], opacity: [0, 0.5], easing: 'linear' },
			{ range: [50, 65], opacity: [0.5, 1], easing: 'linear' },
			{ range: [65, 100], opacity: [1, 1], easing: 'linear' }
		]
	},
	runoff: {
		unit: 'mm/h',
		// Read per hour, like precipitation. Finer bands for smaller amounts:
		// most land sheds a few hundredths of a millimetre an hour.
		breakpoints: [0, 0.03, 0.06, 0.15, 0.3, 0.6, 1.2, 2, 3, 5, 8],
		colorSegments: [
			{ range: [0, 0.3], colors: ['#c8f0ff', '#51c7eb'] }, // pale cyan to cyan
			{ range: [0.3, 2], colors: ['#51c7eb', '#3479de'] }, // cyan to blue
			{ range: [2, 8], colors: ['#3479de', '#5143a8'] } // blue to indigo
		],
		opacitySegments: [
			{ range: [0, 0.03], opacity: [0, 0.45] },
			{ range: [0.03, 0.6], opacity: [0.45, 0.85] },
			{ range: [0.6, 8], opacity: [0.85, 1] }
		]
	},
	shortwave: {
		unit: 'W/m²',
		breakpoints: [
			0, 25, 50, 75, 100, 150, 200, 300, 350, 400, 450, 500, 550, 600, 700, 800, 900, 1000, 1100
		],
		colorSegments: [
			{
				range: [0, 150],
				colors: ['#000930', 'purple']
			},
			{
				range: [150, 500],
				colors: ['purple', 'orange']
			},
			{
				range: [500, 900],
				colors: ['orange', 'yellow']
			},
			{
				range: [900, 1100],
				colors: ['yellow', 'white']
			}
		],
		opacitySegments: [
			{ range: [0, 100], opacity: [0.8, 0.9], easing: 'linear' },
			{ range: [100, 1000], opacity: [0.9, 1], easing: 'linear' }
		]
	},
	snow_depth: {
		unit: 'm',
		breakpoints: [0, 0.01, 0.05, 0.1, 0.2, 0.5, 1, 1.5, 2, 3, 4, 5],
		colorSegments: [
			{ range: [0, 1.5], colors: ['#008000', '#ffff00'] },
			{ range: [1.5, 3.5], colors: ['#ffff00', '#ff0000'] },
			{ range: [3.5, 5], colors: ['#ff0000', '#800080'] }
		],
		opacitySegments: [
			{ range: [0, 0.01], opacity: [0, 1], easing: 'linear' },
			{ range: [0.01, 5], opacity: [1, 1], easing: 'linear' }
		]
	},
	// Fresh snow in cm, the scale contributed in #322: its range reaches the
	// extremes a 6-hourly step can hold, and the first visible band starts
	// above the raster's half-quantum sampling offset (0.05 for a water
	// equivalent stored in 0.1 mm steps), so zero snowfall stays transparent.
	snowfall: {
		unit: 'cm/h',
		breakpoints: [0, 0.1, 0.5, 1, 2, 3, 5, 7, 10, 15, 20, 30, 40, 60, 100],
		colorSegments: [
			{ range: [0, 0.1], colors: ['#ffffff', '#4cd8fb'] },
			{ range: [0.1, 1], colors: ['#4cd8fb', 'blue'] },
			{ range: [1, 5], colors: ['blue', '#00b400'] },
			{ range: [5, 20], colors: ['#00b400', 'yellow'] },
			{ range: [20, 100], colors: ['yellow', 'red'] }
		],
		opacitySegments: [
			{ range: [0, 0.1], opacity: [0, 0.6], easing: 'linear' },
			{ range: [0.1, 1], opacity: [0.6, 1], easing: 'linear' },
			{ range: [1, 5], opacity: [1, 1], easing: 'linear' },
			{ range: [5, 20], opacity: [1, 1], easing: 'linear' },
			{ range: [20, 100], opacity: [1, 1], easing: 'linear' }
		]
	},
	soil_moisture: {
		unit: 'vol. %',
		breakpoints: [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5],
		colorSegments: [
			{ range: [0, 0.15], colors: ['#e8c88a', '#c68b67'] },
			{ range: [0.15, 0.3], colors: ['#c68b67', '#cad988'] },
			{ range: [0.3, 0.5], colors: ['#a4f5ff', '#5172be'] }
		],
		opacitySegments: [
			{ range: [0, 0.0001], opacity: [0, 1], easing: 'linear' },
			{ range: [0.0001, 0.5], opacity: [1, 1], easing: 'linear' }
		]
	},
	swell: {
		unit: 'm',
		breakpoints: [0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10],
		colorSegments: [
			{ range: [0, 2], colors: ['#0000ff', '#008000'] },
			{ range: [2, 6], colors: ['#008000', '#ffa500'] },
			{ range: [6, 10], colors: ['#ffa500', '#ff0000'] }
		],
		opacitySegments: [{ range: [0, 10], opacity: [0.7, 0.7], easing: 'linear' }]
	},
	swell_period: {
		unit: 's',
		breakpoints: [0, 3, 5, 7, 9, 11, 13, 15, 17, 20],
		colorSegments: [{ range: [0, 20], colors: ['#a0614b', '#dfcd8c', '#34ad4a', '#2679be'] }],
		opacitySegments: [{ range: [0, 20], opacity: [1, 1], easing: 'linear' }]
	},
	temperature: {
		unit: '°C',
		breakpoints: [
			-80, -65, -50, -40, -32, -28, -24, -20, -17.5, -15, -12.5, -10, -8, -6, -4, -2, 0, 2, 4, 6, 8,
			10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46, 48, 50
		],
		colorSegments: [
			{ range: [-80, -35], colors: ['#4A0D00', '#ef07ef'] },
			{ range: [-35, -10], colors: ['#ef07ef', '#0034ff'] },
			{ range: [-10, 0], colors: ['#0034ff', '#A4DAF5'] },
			{ range: [0, 12], colors: ['#72E8A5', 'green'] },
			{ range: [12, 20], colors: ['green', 'yellow'] },
			{ range: [20, 30], colors: ['yellow', 'orange'] },
			{ range: [30, 42], colors: ['orange', 'red'] },
			{ range: [42, 50], colors: ['red', '#93001a'] }
		],
		opacitySegments: [{ range: [-80, 50], opacity: [1, 1], easing: 'linear' }]
	},
	temperature_2m_anomaly: {
		unit: 'K',
		breakpoints: [-5, -4, -3, -2, -1, -0.5, 0, 0.5, 1, 2, 3, 4, 5],
		colorSegments: [
			{ range: [-5, 0.0], colors: ['#0000ff', '#ffffff'] },
			{ range: [0.0, 5], colors: ['#ffffff', '#ff0000'] }
		],
		opacitySegments: [
			{ range: [-5, 0], opacity: [1, 0], easing: 'power-inverse', exponent: 0.5 },
			{ range: [0, 5], opacity: [0, 1], easing: 'power', exponent: 0.5 }
		]
	},
	thunderstorm: {
		unit: '%',
		breakpoints: [0, 5, 10, 20, 30, 40, 50, 60, 70, 80, 90],
		colorSegments: [
			{ range: [0, 33], colors: ['#0000ff', '#008000'] },
			{ range: [33, 66], colors: ['#008000', '#ffa500'] },
			{ range: [66, 100], colors: ['#ffa500', '#ff0000'] }
		],
		opacitySegments: [{ range: [0, 100], opacity: [0, 1], easing: 'power', exponent: 1.5 }]
	},
	total_column: {
		unit: 'kg/m²',
		breakpoints: [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 100, 150],
		colorSegments: [
			{ range: [0, 5], colors: ['#52AEFF', '#52AEFF'] },
			{ range: [5, 30], colors: ['#52AEFF', '#000066'] },
			{ range: [30, 45], colors: ['#FFC0CB', 'red'] },
			{ range: [45, 60], colors: ['red', '#93001a'] },
			{ range: [60, 150], colors: ['#93001a', 'black'] }
		],
		opacitySegments: [
			{ range: [0, 5], opacity: [0, 0.4], easing: 'linear' },
			{ range: [5, 30], opacity: [0.4, 0.8], easing: 'linear' },
			{ range: [30, 50], opacity: [0.8, 1], easing: 'linear' }
		]
	},

	uv: {
		unit: '',
		breakpoints: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
		colorSegments: [
			{
				range: [0, 12],
				colors: ['#009392', '#39b185', '#9ccb86', '#e9e29c', '#eeb479', '#e88471', '#cf597e']
			}
		],
		opacitySegments: [{ range: [0, 12], opacity: [1, 1], easing: 'linear' }]
	},
	// Plant water demand: blue while the air is near saturation, green around
	// the 0.8 to 1.2 kPa band crops prefer, warm colours as the air dries out.
	vapour_pressure_deficit: {
		unit: 'kPa',
		breakpoints: [0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6, 2, 2.5, 3, 3.5, 4, 5, 6],
		colorSegments: [
			{ range: [0, 0.8], colors: ['#0034ff', '#72E8A5'] },
			{ range: [0.8, 1.6], colors: ['#72E8A5', 'green', 'yellow'] },
			{ range: [1.6, 3], colors: ['yellow', 'orange', 'red'] },
			{ range: [3, 6], colors: ['red', '#93001a'] }
		],
		opacitySegments: [{ range: [0, 6], opacity: [1, 1], easing: 'linear' }]
	},
	vertical_velocity: {
		unit: 'm/s',
		breakpoints: [-0.75, -0.5, -0.3, -0.15, -0.05, 0, 0.05, 0.15, 0.3, 0.5, 0.75],
		colorSegments: [
			{ range: [-0.75, 0], colors: ['#0000ff', '#ffffff'] },
			{ range: [0, 0.75], colors: ['#ffffff', '#ff0000'] }
		],
		opacitySegments: [
			{ range: [-0.75, 0], opacity: [1, 0], easing: 'power-inverse', exponent: 1.5 },
			{ range: [0, 0.75], opacity: [0, 1], easing: 'power', exponent: 1.5 }
		]
	},
	visibility: {
		unit: 'm',
		breakpoints: [0, 100, 200, 500, 1000, 2000, 3000, 5000, 7500, 10000, 15000, 20000],
		colorSegments: [
			{ range: [0, 1000], colors: ['#800080', '#ff0000'] }, // dense fog -> fog
			{ range: [1000, 5000], colors: ['#ff0000', '#ffa500', '#ffff00'] }, // mist / poor
			{ range: [5000, 10000], colors: ['#ffff00', '#008000'] }, // moderate
			{ range: [10000, 20000], colors: ['#008000', '#4682b4'] } // good -> very good
		],
		opacitySegments: [
			{ range: [0, 10000], opacity: [1, 1], easing: 'linear' },
			{ range: [10000, 20000], opacity: [1, 0], easing: 'linear' } // clear air fades out
		]
	},
	// Heat-stress view: green up to the mid twenties, red from the 31 °C limit
	// of human heat tolerance, dark red above the classic 35 °C threshold.
	wet_bulb_temperature_2m: {
		unit: '°C',
		breakpoints: [
			-30, -20, -10, -5, 0, 5, 10, 15, 18, 20, 22, 24, 26, 28, 30, 31, 32, 33, 34, 35, 36, 38, 40
		],
		colorSegments: [
			{ range: [-30, 0], colors: ['#0034ff', '#A4DAF5'] },
			{ range: [0, 20], colors: ['#72E8A5', 'green'] },
			{ range: [20, 26], colors: ['green', 'yellow'] },
			{ range: [26, 31], colors: ['yellow', 'orange'] },
			{ range: [31, 35], colors: ['orange', 'red'] },
			{ range: [35, 40], colors: ['red', '#93001a'] }
		],
		opacitySegments: [{ range: [-30, 40], opacity: [1, 1], easing: 'linear' }]
	},
	wind: {
		unit: 'm/s',
		breakpoints: [0, 0.3, 0.6, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 18, 21, 25, 30, 40],
		// Roughly Beaufort-paced above a moderate breeze: yellow around a fresh
		// breeze (10 m/s), orange for a strong breeze, red from a near gale
		// (18 m/s), purple for storm force. A wider green band would make winds
		// that are already strong at ground level look harmless.
		colorSegments: [
			{ range: [0, 5], colors: ['steelblue', 'green'] },
			{ range: [5, 12], colors: ['green', 'orange'] },
			{ range: [12, 18], colors: ['orange', '#ff0000'] },
			{ range: [18, 25], colors: ['#ff0000', '#800080'] },
			{ range: [25, 40], colors: ['#800080', '#740505'] }
		],
		opacitySegments: [
			{ range: [0, 0.3], opacity: [0, 0.1], easing: 'linear' },
			{ range: [0.3, 1], opacity: [0.1, 0.2], easing: 'linear' },

			{ range: [1, 7], opacity: [0.2, 1], easing: 'linear' },
			{ range: [7, 40], opacity: [1, 1], easing: 'linear' }
		]
	}
};

interface GeneratedColorScale {
	unit: string;
	breakpoints: number[];
	colors: RGBA[] | { light: RGBA[]; dark: RGBA[] };
}

function generateColorScales(): Record<string, GeneratedColorScale> {
	const colorScales: Record<string, GeneratedColorScale> = {};

	for (const [key, definition] of Object.entries(colorScaleDefinitions)) {
		const { unit, breakpoints } = definition;

		if (needsVariants(definition)) {
			// Generate separate light and dark colors
			const lightColors = generateColorsAtBreakpoints(definition, 'light');
			const darkColors = generateColorsAtBreakpoints(definition, 'dark');
			colorScales[key] = {
				unit,
				breakpoints,
				colors: { light: lightColors, dark: darkColors }
			};
		} else {
			// Single color array for both modes
			const colors = generateColorsAtBreakpoints(definition, 'light');
			colorScales[key] = {
				unit,
				breakpoints,
				colors
			};
		}
	}

	return colorScales;
}

function serializeRGBAArray(colors: RGBA[], indent: string): string {
	let content = '[';
	for (const c of colors) {
		content += `\n${indent}[${c[0]}, ${c[1]}, ${c[2]}, ${c[3]}],`;
	}
	content += `\n${indent.slice(0, -1)}]`;
	return content;
}

function generateTypeScript(): void {
	const colorScales = generateColorScales();

	let content = `import type { ColorScales } from '../types';

export const COLOR_SCALES: ColorScales = {`;

	for (const [key, colorScale] of Object.entries(colorScales)) {
		const { unit, breakpoints, colors } = colorScale;

		const hasVariants = !Array.isArray(colors);

		content += `
	'${key}': {
		type: 'breakpoint',
		unit: '${unit}',
		breakpoints: [${breakpoints.join(', ')}],`;

		if (hasVariants) {
			content += `
		colors: {
			light: ${serializeRGBAArray(colors.light, '\t\t\t\t')},
			dark: ${serializeRGBAArray(colors.dark, '\t\t\t\t')},
		},`;
		} else {
			content += `
		colors: ${serializeRGBAArray(colors, '\t\t\t')},`;
		}

		content += `
	},`;
	}

	content += `
};
`;

	const outputPath = join(__dirname, '../src/utils/color-scales.ts');
	writeFileSync(outputPath, content);
	console.log('✅ Generated breakpoint color scales at:', outputPath);
}

generateTypeScript();
