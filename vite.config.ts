import dts from 'unplugin-dts/rolldown';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		dts({
			exclude: ['src/tests'],
			entryRoot: 'src',
			insertTypesEntry: true
		})
	],
	// Asset URLs are resolved relative to the chunk that references them, so the
	// package works from any directory (node_modules, a CDN path), not a site root.
	base: './',
	build: {
		modulePreload: false,
		rolldownOptions: {
			// A plain entry rather than `build.lib`: lib mode always inlines assets,
			// which would turn the file reader's WASM binary into a 1 MB base64
			// data URL. As a separate file it is a quarter smaller, is only fetched
			// on the first data read and is cached on its own.
			// The GPU layer is its own entry (`…/gpu`); the modules both entries use
			// land in shared chunks, so they keep one protocol state between them.
			// The GRIB helpers are one too (`…/grib`), which keeps their variable
			// tables out of the main entry; the GRIB reader itself is a chunk the
			// file reader imports on the first index URL.
			input: { index: 'src/index.ts', gpu: 'src/gpu/index.ts', grib: 'src/grib/index.ts' },
			output: {
				entryFileNames: '[name].mjs',
				chunkFileNames: '[name].mjs',
				assetFileNames: '[name][extname]'
			},
			preserveEntrySignatures: 'strict'
		}
	},
	worker: {
		// The tile worker is a plain file next to the module, like the WASM binary.
		rolldownOptions: {
			output: {
				entryFileNames: '[name].js'
			}
		}
	}
});
