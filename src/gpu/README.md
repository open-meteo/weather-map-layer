# GPU custom layer (experimental)

`WeatherGpuLayer` renders the weather field on the GPU, straight into the
map's WebGL2 context: no tiles, no ImageBitmaps. It shares the om:// URL
grammar, the protocol state cache and the file reader with the CPU tile path, so a GPU layer and the tile protocol pointed at the same
URL share one fetch and one in-memory copy of the data.

| Shared with the CPU path           | From                                                  |
| ---------------------------------- | ----------------------------------------------------- |
| om:// URL grammar + render options | `utils/parse-request.ts`, `parse-url.ts`              |
| Data loading, state cache, reader  | `om-protocol-state.ts`, `om-file-reader.ts`           |
| Grid definitions + bounds/ranges   | `types.ts` (`GridData`), `grids/*` (CPU classes)      |
| Projection constants               | `grids/projections.ts` (instantiated, fields read)    |
| Colour scale semantics             | `utils/styling.ts` (`makeColorSampler` bakes the LUT) |
| Point sampling for arrows          | `utils/samplers.ts` (the tile worker's samplers)      |
| Contour labels, wind barbs         | CPU vector tiles only (not ported)                    |

The per-pixel projection, interpolation and colour mapping are GLSL ports in
`shader-source.ts` that mirror `grids/regular.ts` / `grids/projected.ts` /
`grids/gaussian.ts` / `grids/interpolations.ts`.

## Usage

The layer has its own entry point, so the main bundle stays free of it:

```js
import { omProtocol } from '@openmeteo/weather-map-layer';
import { WeatherGpuLayer } from '@openmeteo/weather-map-layer/gpu';

maplibregl.addProtocol('om', omProtocol); // popups etc. still work
const layer = new WeatherGpuLayer({ opacity: 0.75 });
map.addLayer(layer, 'waterway-tunnel');
await layer.setUrl('om://…/2025-06-06T1200.om?variable=temperature_2m');
```

The grid values sit in `R32F` textures; a fragment shader on a mesh over the
grid's mercator bounds evaluates every visible screen pixel per frame. Hence:

- **Free restyling**: interpolation method, colour scale, blending and opacity
  are uniform/LUT changes; the next frame simply uses them.
- **Temporal value blending**: `setUrl` to another timestep on the same grid
  mixes the _data values_ in-shader (`mix(prev, next, t)`), real temporal
  interpolation rather than an alpha fade of two rendered frames. A variable
  or domain switch dissolves instead (opacity-compensated crossfade).
- **Holding between two timesteps**: `setUrlPair(fromUrl, toUrl, factor)`
  loads two timesteps of the same variable and grid and keeps the layer at
  `mix(from, to, factor)`; `setBlendFactor(factor)` then moves it without
  loading anything, so a time slider can stop anywhere in between. This is a
  linear blend of the two fields, not a forecast for that time: a moving
  shower fades between its two positions instead of travelling.
  A seamless composite holds the pair per sub-layer; one that has only one of
  the two timesteps (past its forecast horizon) is left out for that pair.
- **No stale tiles**: zoom/pan re-evaluates every pixel each frame.
- **prepareUrl/commit**: the load resolves to a commit callback so a host can
  prepare several layers and commit them in the same frame; `setUrl` is
  prepare + immediate commit. `drawRaster: false` gives an overlay-only layer.
- **warmUrl**: brings the values of a URL onto the GPU without showing them,
  while the texture budget has room. A host that prefetches time steps lets
  them wait as textures; it leaves a load in flight alone, so it can run
  beside an animation. Not for seamless composites and native ICON grids.

## Features

- Grids: `regular`, all `projected*` types and the **reduced gaussian** grid
  (the flat value array is packed into a 2D texture; the per-row longitude
  count / index arithmetic of `grids/gaussian.ts` runs in the shader).
- **Native ICON grids** (`latband`, latband-mesh.ts): no per-pixel lookup
  exists for the model's cell order, so the grid is drawn as the mesh of its
  cell centres: the hexagons they form, each a fan of triangles around its
  centre, which pull their cells' values from the value texture in the vertex
  stage. Per fragment, 'nearest' takes the closer of the fan triangle's two
  cells, 'linear' interpolates between them and the centre (the mean of the
  hexagon), and the smooth methods follow a cubic patch held within the
  hexagon's values: the rules of the CPU tiles (`LatBandGrid`), on the very
  same mesh. It is built once, in a worker, and uploaded once; each view draws
  the polygon ranges around it, at full resolution. Below two pixels per cell
  the smooth methods draw linear, which looks the same there.
- **Seamless composite domains** render as one multi-layer pass: per-layer
  sampling functions are generated into a single shader and at every pixel
  the finest sub-domain with data wins (hard winner-takes-all, finest-first,
  like the CPU worker). Sub-layers load lazily per zoom level with the same
  viewport/lead-time gates as the CPU handler; a sub-layer joining or leaving
  the drawn set ramps in with a reveal morph out of (or back into) the
  coarser field instead of popping. A composite of native ICON grids
  (`dwd_icon_seamless`) cannot share one shader pass, since a mesh only draws
  alone: its layers draw one by one, coarsest first, into an offscreen target
  (composite-target.ts) where every finer layer takes over the pixels it has
  data for, and the result is composited onto the map. A layer joining or
  leaving fades in colours there, where the single pass morphs values.
- **Wind arrows** (`setArrows`, arrows.ts): a hybrid pass in the same layer.
  The CPU samples speed/direction at a sparse map-fixed lattice with the tile
  worker's samplers (incl. the seamless vector blend), the GPU draws one
  instanced arrow per anchor through `projectTile`. Each instance carries its
  previous and current state, mixed by the raster's temporal `u_mix`, so
  arrows rotate/grow/fade across timesteps. A foreshortening probe fades them
  at the globe's limb and polar convergence.
- **Wind particle animation** (`setParticles`, particles.ts): particles
  advect through the wind field and leave fading trails. State lives in
  ping-pong RGBA32F textures; the update pass reads the protocol's speed and
  direction arrays as they are (the speed texture is the raster's own) and
  turns each grid point into its east/north components before interpolating,
  with the same generated grid samplers as the raster, so all grid kinds and
  seamless composites work and no component copies are kept. `fieldDownsample`
  advects through a copy averaged by component over blocks of grid cells
  instead of the native grid (regular and projected grids). A native ICON
  grid has no per-point lookup in a shader, so its particles read the field
  from a regular lattice about as fine as the cells (latband-lattice.ts):
  every node takes its nearest cell, looked up once per grid.
  Trails accumulate in screen-space RGBA8 buffers; a camera
  move reprojects the history (plane homography on flat mercator, a two-pass
  warp through mercator space on the globe and over terrain), so trails
  survive pan/zoom/rotate/pitch and the globe transition; only a projection
  variant switch clears them. Any variable with a direction pair animates
  (waves, swell, currents); `shape: 'dash'` draws motion-oriented dashes.
  Requires `EXT_color_buffer_float` (else the pass is a no-op).
- **Advected temporal blend** (`setAdvection`): while one timestep morphs
  into the next, the field is carried along a wind instead of mixing in
  place: the previous field is read upwind and the next one downwind of
  where the air travels between the two, so rain and cloud drift with the
  flow, and the contour lines with them. The host names the wind variables to
  try, in order (the flow at the height of the cloud, e.g. the 700 hPa wind
  for rain); the first one the domain has is read from the same file, and a
  domain with none keeps the plain blend. On regular and projected grids the
  wind is kept at every fourth point of both axes: held against the real
  timestep in between, the blend is as close as with the full wind, which
  would take twice the memory of the field it carries. A second argument
  sets the share of the wind's way the field is carried: weather systems move
  slower than the air blowing through them. Steps of up to six hours. A
  seamless composite reads the wind of every sub-domain it draws and drifts
  as one where all of them have it. The mesh of a native ICON
  grid cannot be read away from its own points: it draws its blend in place
  and adds what the drift changes about it, read from the lattice of the
  grid, which is nothing at either end of the blend.
- **Contour isolines** (`setContours`): antialiased lines at every multiple
  of a step or at explicit levels (the URL's `intervals` / colour-scale
  breakpoints), with the CPU contour style's modulo classes. They are traced
  on the contour lattice (contour-field.ts), not on the grid: the composite
  value is written to a lattice fixed in the world, 2 px a cell at the tile
  zoom of the view, and the raster pass draws the lines of a cubic B-spline
  through it. Where the grid's cells are smaller than a couple of lattice
  cells, the field is sampled twice as fine and smoothed lightly first
  (`contourSampling`), so a view of the whole world does not trace every cell
  of rough terrain as a ring; closer up the lattice holds the field as it is
  and the lines run along the edges of the colour bands. This works alike on
  every grid and across the layers of a composite, and the lines morph with
  the temporal blend and follow the globe and the terrain. The lattice and
  its sampling are those of the CPU contour tiles (utils/contours.ts), so the
  lines run under the labels of those tiles. Requires
  `EXT_color_buffer_float` (else no lines are drawn).
- **Clipping**: rectangular bounds, and polygons through an in-shader mask
  (clip-mask.ts); `setClipping` restyles live without reloading data.
- **Globe projection**: every pass compiles its vertex stage around
  MapLibre's per-projection `shaderData` prelude (`projectTile`), so
  mercator, globe and the transition render natively; the raster mesh is
  subdivided so it curves around the sphere. Data poleward of the mercator
  clamp (±85.05°) leaves the polar caps empty on the globe.
- **3D terrain draping** (terrain-elevation.ts, surface-target.ts): MapLibre
  drapes only its built-in layer types, so with terrain enabled the layer
  builds its own mercator-space elevation texture from the map's raster-dem
  terrain tiles (the map's `get_elevation` logic, exaggeration applied) and
  every vertex shader lifts its vertices onto the ground. The passes render
  into an offscreen target with a depth pre-pass of the surface, so a ridge
  hides what lies behind it; the particles read the surface depth and
  visibility maps to hide behind relief as well.
- **Texture residency**: value textures are cached in VRAM under a byte
  budget (`textureCacheMb`), shared by every layer on the same GL context.
  A texture lives as long as its data array (in the protocol state cache or
  a frame on screen) and is freed once that array is collected, so the cache
  never keeps decoded data in RAM; `hasTextureForUrl` tells a host which
  timesteps are resident. How many stay resident therefore follows the state
  cache: its count (`maxStatesWithData`), or as many as fit its memory budget
  when the host sets `maxStateBytes`. A grid wider or taller than
  `MAX_TEXTURE_SIZE` is packed row-major into narrower texture rows at full
  resolution.
- **Capabilities and failures**: `detectGpuSupport()` probes once whether
  WebGL2, float render targets (particles) and a hardware renderer are
  available, so a host can pick the CPU tile path up front. A layer that
  cannot draw (shader build failure, a grid too large even when packed,
  VRAM exhausted) goes blank and calls `onFatalError` once.

## Known gaps

- Wind particles over a seamless composite do not blend timesteps: in a pair
  held by `setUrlPair` they follow its second timestep whatever the factor.
- Banded (non-blend) colour scales sample a 2048-texel LUT with NEAREST, so
  band edges are quantised to `range/2048`; visually identical in practice,
  but an exact in-shader breakpoint search is the precise fix.
- fp32: shader math is single precision (CPU is double). Expect sub-pixel
  differences, and potential jitter at very high zoom (z ≳ 12); the standard
  fix (camera-relative coordinates) is a follow-up.
- NaN cells are encoded as a large sentinel at upload (`MISSING_SENTINEL`)
  because NaN in float textures is driver-dependent.
- WebGL context loss: MapLibre drops custom layers (calling `onRemove`, which
  frees the shared renderer); the host re-adds them after
  `webglcontextrestored`.
- Native ICON grids have no advected blend (it samples the field at
  arbitrary points, which the mesh draw cannot).
