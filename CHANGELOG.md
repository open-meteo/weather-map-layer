# Changelog

## [0.4.4](https://github.com/open-meteo/weather-map-layer/compare/v0.4.3...v0.4.4) (2027-01-01)


### Bug Fixes

* keep a finer model off the rest of a composite while the wind drift blends ([#458](https://github.com/open-meteo/weather-map-layer/issues/458)) ([911124e](https://github.com/open-meteo/weather-map-layer/commit/911124edf8ed7016671c7cb802cb794d4ea1e28c))


### Performance Improvements

* keep the wind of the drift at every fourth grid point ([#457](https://github.com/open-meteo/weather-map-layer/issues/457)) ([2edf22f](https://github.com/open-meteo/weather-map-layer/commit/2edf22f62b86fe186f222c3259336f2d5ff76417))

## [0.4.3](https://github.com/open-meteo/weather-map-layer/compare/v0.4.2...v0.4.3) (2026-12-31)


### Features

* bring a URL's values onto the GPU without showing them ([#456](https://github.com/open-meteo/weather-map-layer/issues/456)) ([f8b372b](https://github.com/open-meteo/weather-map-layer/commit/f8b372b8d0ee10885a48289eecc4d5efd649c41f))
* let the host set how far the wind carries a field through a blend ([#454](https://github.com/open-meteo/weather-map-layer/issues/454)) ([b5ae56c](https://github.com/open-meteo/weather-map-layer/commit/b5ae56cd79ff3baacd1e94dc5644f9a7bbc5644e))


### Bug Fixes

* keep arrows and contour lines inside a clipping box without polygons ([#453](https://github.com/open-meteo/weather-map-layer/issues/453)) ([b5350ed](https://github.com/open-meteo/weather-map-layer/commit/b5350ed23b3c22e2c9e8e8f9eb145c312c5730b4))
* keep grid points inside the clipping box ([#449](https://github.com/open-meteo/weather-map-layer/issues/449)) ([81cbf58](https://github.com/open-meteo/weather-map-layer/commit/81cbf58cd9a74887548766175abb06f724542458))
* keep the wind drift from flickering along the border of a regional model ([#455](https://github.com/open-meteo/weather-map-layer/issues/455)) ([c2e25cf](https://github.com/open-meteo/weather-map-layer/commit/c2e25cf5fe4f29f5690836af1b432064cd951089))
* wrap samples the wind drift carries across the antimeridian ([#451](https://github.com/open-meteo/weather-map-layer/issues/451)) ([f7610e8](https://github.com/open-meteo/weather-map-layer/commit/f7610e83d68a5607ee2a068f08b5a08826afcd76))


### Performance Improvements

* do a CPU tile's per-row and per-column work once ([#450](https://github.com/open-meteo/weather-map-layer/issues/450)) ([e391164](https://github.com/open-meteo/weather-map-layer/commit/e3911641e5ab8279bbf9cf2da9b94b163c5f896f))

## [0.4.2](https://github.com/open-meteo/weather-map-layer/compare/v0.4.1...v0.4.2) (2026-12-30)


### Features

* carry rain and cloud along the wind through the temporal blend ([#439](https://github.com/open-meteo/weather-map-layer/issues/439)) ([fdbb436](https://github.com/open-meteo/weather-map-layer/commit/fdbb436f75a9c6ab5436ea0e3ec187892430f72c))
* draw time steps from textures kept on the GPU ([#446](https://github.com/open-meteo/weather-map-layer/issues/446)) ([ceb633f](https://github.com/open-meteo/weather-map-layer/commit/ceb633f6e3fa542351fd09603020db1f6e22319a))
* let the host limit the frame rate of blends ([#448](https://github.com/open-meteo/weather-map-layer/issues/448)) ([6785c3d](https://github.com/open-meteo/weather-map-layer/commit/6785c3def49b70e97412c42e679605ec60b1239d))
* read indexed GRIB2 files (NOAA GFS archive, ECMWF open data) ([#384](https://github.com/open-meteo/weather-map-layer/issues/384)) ([1376a81](https://github.com/open-meteo/weather-map-layer/commit/1376a817ad44630e5bff4bc8ba2a6e649fa762fe))


### Bug Fixes

* **colorscales:** use seconds for wind wave periods and peak swell periods ([#440](https://github.com/open-meteo/weather-map-layer/issues/440)) ([0b1af52](https://github.com/open-meteo/weather-map-layer/commit/0b1af52f0ce471427d16dc0a6af1c439267b2c64))
* improvement to color scale for 5 air quality variables ([#441](https://github.com/open-meteo/weather-map-layer/issues/441)) ([649778d](https://github.com/open-meteo/weather-map-layer/commit/649778d7fde28dcaba4677d69b7cd4e28859806b))
* let a blend keep the duration it started with ([#445](https://github.com/open-meteo/weather-map-layer/issues/445)) ([e4f75e8](https://github.com/open-meteo/weather-map-layer/commit/e4f75e86b151e93722528acd67098745589588ad))
* read the right column at the seam and on the nodes of regular grids ([#444](https://github.com/open-meteo/weather-map-layer/issues/444)) ([1daa1fa](https://github.com/open-meteo/weather-map-layer/commit/1daa1fa0fc25ae6bf8223e8fe2eac7931a8f3fda))
* span the blended colour lookup up to the last band centre ([#442](https://github.com/open-meteo/weather-map-layer/issues/442)) ([a3f15ba](https://github.com/open-meteo/weather-map-layer/commit/a3f15ba8cc6d334a7f8208afe4653b79d1b87b76))


### Performance Improvements

* decode large fields in bands and speed up the upload copy ([#447](https://github.com/open-meteo/weather-map-layer/issues/447)) ([d11579d](https://github.com/open-meteo/weather-map-layer/commit/d11579d08ddde6e38fc79e0ceb044e0cdb91f534))

## [0.4.1](https://github.com/open-meteo/weather-map-layer/compare/v0.4.0...v0.4.1) (2026-12-29)


### Features

* Color scale for 5 air quality variables: ([#436](https://github.com/open-meteo/weather-map-layer/issues/436)) ([1f09a40](https://github.com/open-meteo/weather-map-layer/commit/1f09a4055173a63e9f95be7729fe5a6703f91ef1))
* trace contour lines on a smoothed lattice, on the GPU and in the tiles ([#438](https://github.com/open-meteo/weather-map-layer/issues/438)) ([cd39b43](https://github.com/open-meteo/weather-map-layer/commit/cd39b433d865ddbf634f0473bc9a0efd0d493af0))

## [0.4.0](https://github.com/open-meteo/weather-map-layer/compare/v0.3.5...v0.4.0) (2026-12-25)


### ⚠ BREAKING CHANGES

* native icon seamless ([#425](https://github.com/open-meteo/weather-map-layer/issues/425))

### Features

* add lifted_index color scale ([#422](https://github.com/open-meteo/weather-map-layer/issues/422)) ([1a48757](https://github.com/open-meteo/weather-map-layer/commit/1a48757dba1f08c123ef39abba9558c0f876fce6))
* native icon grids ([#423](https://github.com/open-meteo/weather-map-layer/issues/423)) ([0218013](https://github.com/open-meteo/weather-map-layer/commit/021801323338c190df2d79ca31e828ed779040b4))
* native icon seamless ([#425](https://github.com/open-meteo/weather-map-layer/issues/425)) ([1b02de0](https://github.com/open-meteo/weather-map-layer/commit/1b02de0af29d2e2855936eec2f2c2c9cf0744f0c))
* partial reads for native icon data ([#427](https://github.com/open-meteo/weather-map-layer/issues/427)) ([d99c8cd](https://github.com/open-meteo/weather-map-layer/commit/d99c8cd642598b1fc8813b9a7bbcb06ffce6b318))


### Performance Improvements

* draw native icon grids from a lattice when zoomed out ([#432](https://github.com/open-meteo/weather-map-layer/issues/432)) ([405bfed](https://github.com/open-meteo/weather-map-layer/commit/405bfed84ba9594e05fe3257d80694f2dfccf266))

## [0.3.5](https://github.com/open-meteo/weather-map-layer/compare/v0.3.4...v0.3.5) (2026-12-24)


### Features

* add a color scale for runoff ([#416](https://github.com/open-meteo/weather-map-layer/issues/416)) ([33e6d9f](https://github.com/open-meteo/weather-map-layer/commit/33e6d9fab207fd0bfc32a4f0674592311ecbd7c9))
* hold the gpu layer between two timesteps ([#417](https://github.com/open-meteo/weather-map-layer/issues/417)) ([4afccde](https://github.com/open-meteo/weather-map-layer/commit/4afccde0dee585a7cdb965310cde243bac730faa))
* update file reader to rust ([#418](https://github.com/open-meteo/weather-map-layer/issues/418)) ([1944561](https://github.com/open-meteo/weather-map-layer/commit/19445610f60b8a76312c622535635a68b6e43580))


### Bug Fixes

* **ci:** remediate the Plumber findings ([#419](https://github.com/open-meteo/weather-map-layer/issues/419)) ([00722f0](https://github.com/open-meteo/weather-map-layer/commit/00722f06adffe6774145841ee342c19e8293a49e))
* keep a dry cell transparent on steps shorter than an hour ([#424](https://github.com/open-meteo/weather-map-layer/issues/424)) ([b4d8ddb](https://github.com/open-meteo/weather-map-layer/commit/b4d8ddba5515e71dfa483501759a80138f790169))
* remove the rain mode of the particles ([#428](https://github.com/open-meteo/weather-map-layer/issues/428)) ([5bf2544](https://github.com/open-meteo/weather-map-layer/commit/5bf2544381e4f6ad629a11ae9a13128f4d404478))
* replace hrrr with the rrfs domains in the gfs seamless ([#408](https://github.com/open-meteo/weather-map-layer/issues/408)) ([13595fb](https://github.com/open-meteo/weather-map-layer/commit/13595fb2b71341b6ad09f35fa6e50976db84bdde))
* runoff per hour ([#420](https://github.com/open-meteo/weather-map-layer/issues/420)) ([137868c](https://github.com/open-meteo/weather-map-layer/commit/137868cc7c1e3e3673e4e96c44f3b361462c523f))

## [0.3.4](https://github.com/open-meteo/weather-map-layer/compare/v0.3.3...v0.3.4) (2026-12-17)


### Features

* add an experimental gpu custom layer ([#309](https://github.com/open-meteo/weather-map-layer/issues/309)) ([f3b797b](https://github.com/open-meteo/weather-map-layer/commit/f3b797b9ea3ae82591922ac9b6c8c099ac096255))


### Bug Fixes

* expose the data state and last load error of a url ([#406](https://github.com/open-meteo/weather-map-layer/issues/406)) ([cecf5b5](https://github.com/open-meteo/weather-map-layer/commit/cecf5b50ba6a7de003b26af41d2818959fd5f6ea))

## [0.3.3](https://github.com/open-meteo/weather-map-layer/compare/v0.3.2...v0.3.3) (2026-12-02)


### Features

* add grid cell polygons ([#371](https://github.com/open-meteo/weather-map-layer/issues/371)) ([e857c64](https://github.com/open-meteo/weather-map-layer/commit/e857c646078fc320ed62ba5264525d240d8dfaca))


### Bug Fixes

* colour blend tints values below the first visible band ([#394](https://github.com/open-meteo/weather-map-layer/issues/394)) ([8048df6](https://github.com/open-meteo/weather-map-layer/commit/8048df6a77106e27cf7fbf40c4b34cc65fddc9b1))

## [0.3.2](https://github.com/open-meteo/weather-map-layer/compare/v0.3.1...v0.3.2) (2026-11-04)


### Bug Fixes

* replace geosphere arome austria with claef ([#380](https://github.com/open-meteo/weather-map-layer/issues/380)) ([8a5ae9e](https://github.com/open-meteo/weather-map-layer/commit/8a5ae9e4d96602a6413278efaf70d2c7f417259d))
* wave direction for MF Wave ([#382](https://github.com/open-meteo/weather-map-layer/issues/382)) ([55cdd90](https://github.com/open-meteo/weather-map-layer/commit/55cdd90b7d39972d9bd1dab4259f39e40e673c10))

## [0.3.1](https://github.com/open-meteo/weather-map-layer/compare/v0.3.0...v0.3.1) (2026-10-29)


### Features

* add noaa rrfs domains ([#373](https://github.com/open-meteo/weather-map-layer/issues/373)) ([712fd66](https://github.com/open-meteo/weather-map-layer/commit/712fd66db756e410bfbbe17b0fdcfa159118affd))


### Bug Fixes

* featname the time step delta time throughout the API ([#366](https://github.com/open-meteo/weather-map-layer/issues/366)) ([36ab42a](https://github.com/open-meteo/weather-map-layer/commit/36ab42a218fe93c2cf859046412ae0d123722ab5))
* move examples away from `dwd_icon` ([#367](https://github.com/open-meteo/weather-map-layer/issues/367)) ([02743e5](https://github.com/open-meteo/weather-map-layer/commit/02743e59cc34416955f6c9c6db5487f932a6237e))

## [0.3.0](https://github.com/open-meteo/weather-map-layer/compare/v0.2.2...v0.3.0) (2026-10-15)


### ⚠ BREAKING CHANGES

* custom derivation rules ([#347](https://github.com/open-meteo/weather-map-layer/issues/347))

### Features

* add ocean current colour scale ([#362](https://github.com/open-meteo/weather-map-layer/issues/362)) ([a8380e5](https://github.com/open-meteo/weather-map-layer/commit/a8380e5a5e255c1f0045b27f6b91ef7ad7efcb2c))
* cesium adapter ([#352](https://github.com/open-meteo/weather-map-layer/issues/352)) ([b650e2b](https://github.com/open-meteo/weather-map-layer/commit/b650e2be98694cb3fdb576b6efc6a01546858f27))
* custom derivation rules ([#347](https://github.com/open-meteo/weather-map-layer/issues/347)) ([3a52d0d](https://github.com/open-meteo/weather-map-layer/commit/3a52d0d0865f807f4f369706935290be9f78c03e))


### Bug Fixes

* drop the max zoom from the examples ([#359](https://github.com/open-meteo/weather-map-layer/issues/359)) ([9934ede](https://github.com/open-meteo/weather-map-layer/commit/9934ede27207f3a6f84e4a69d00ec6b2d6bcfa6d))
* small correction time_intervals ([#365](https://github.com/open-meteo/weather-map-layer/issues/365)) ([ee3e481](https://github.com/open-meteo/weather-map-layer/commit/ee3e481147eef4752b60c42b248a93030a1a7e1e))

## [0.2.2](https://github.com/open-meteo/weather-map-layer/compare/v0.2.1...v0.2.2) (2026-10-06)


### Bug Fixes

* return an empty tile instead of null from the protocol ([#350](https://github.com/open-meteo/weather-map-layer/issues/350)) ([8fc0719](https://github.com/open-meteo/weather-map-layer/commit/8fc071968185532313f5f09ea0bcfad035ea7fdb))

## [0.2.1](https://github.com/open-meteo/weather-map-layer/compare/v0.2.0...v0.2.1) (2026-09-30)


### Features

* seamless domains ([#317](https://github.com/open-meteo/weather-map-layer/issues/317)) ([8438f7b](https://github.com/open-meteo/weather-map-layer/commit/8438f7bce7424ef39bc8152b66332a70ef03eac0))


### Bug Fixes

* shift the wind colour scale ([#339](https://github.com/open-meteo/weather-map-layer/issues/339)) ([b1a8e45](https://github.com/open-meteo/weather-map-layer/commit/b1a8e45f888d46d2514c5b911ca1fb3adf6c86bf))

## [0.2.0](https://github.com/open-meteo/weather-map-layer/compare/v0.1.1...v0.2.0) (2026-09-21)


### ⚠ BREAKING CHANGES

* esm only ([#329](https://github.com/open-meteo/weather-map-layer/issues/329))

### Features

* esm only ([#329](https://github.com/open-meteo/weather-map-layer/issues/329)) ([06d1e49](https://github.com/open-meteo/weather-map-layer/commit/06d1e493c2b57ffd46dd3118736bc3b31e507684))


### Bug Fixes

* add ukmo ensemble domains ([#335](https://github.com/open-meteo/weather-map-layer/issues/335)) ([648ca86](https://github.com/open-meteo/weather-map-layer/commit/648ca86f7e0c0ccdefceb05afe5d1abfff4de5d2))
* bring the leaflet, openlayers and mapbox adapters up to date ([#332](https://github.com/open-meteo/weather-map-layer/issues/332)) ([056b4a5](https://github.com/open-meteo/weather-map-layer/commit/056b4a5a84a2d433584e24dec31c0676a36727fc))

## [0.1.1](https://github.com/open-meteo/weather-map-layer/compare/v0.1.0...v0.1.1) (2026-09-17)


### Features

* add colorscale for visibility ([#311](https://github.com/open-meteo/weather-map-layer/issues/311)) ([2f1938a](https://github.com/open-meteo/weather-map-layer/commit/2f1938aaf88d2f915f83a4020e2ca5b055b3721d))
* grid boundary polygons and domain data footprints ([#304](https://github.com/open-meteo/weather-map-layer/issues/304)) ([8b2a6e8](https://github.com/open-meteo/weather-map-layer/commit/8b2a6e82c03b574ff63d7069994698ceed80c200))
* wind barbs ([#297](https://github.com/open-meteo/weather-map-layer/issues/297)) ([aa415ab](https://github.com/open-meteo/weather-map-layer/commit/aa415ab7fd201cb77d91a17689c66650108bb496))


### Bug Fixes

* better support multiple variables ([#292](https://github.com/open-meteo/weather-map-layer/issues/292)) ([4c511a3](https://github.com/open-meteo/weather-map-layer/commit/4c511a3555abced05528ebfb9c6caf69cb428768))
* cancel data reads for abandoned frames ([#316](https://github.com/open-meteo/weather-map-layer/issues/316)) ([7ae26ee](https://github.com/open-meteo/weather-map-layer/commit/7ae26eea919a9fb246258cbe3b621d3efb0d4d7f))
* circular direction interpolation ([#303](https://github.com/open-meteo/weather-map-layer/issues/303)) ([16f524b](https://github.com/open-meteo/weather-map-layer/commit/16f524ba5cdac869681b5a3c0f188c813d776026))
* retire bunnycdn ([#306](https://github.com/open-meteo/weather-map-layer/issues/306)) ([37136ba](https://github.com/open-meteo/weather-map-layer/commit/37136ba4efa2abb332222b5079ce29a951b2588f))
* worker errors, meta cache retry, grid memoization, clarify endpoints ([#301](https://github.com/open-meteo/weather-map-layer/issues/301)) ([f2f9d3f](https://github.com/open-meteo/weather-map-layer/commit/f2f9d3f053af44a88d1ba588c48c47b40be37c30))

## [0.1.0](https://github.com/open-meteo/weather-map-layer/compare/v0.0.20...v0.1.0) (2026-08-25)


### ⚠ BREAKING CHANGES

* atomic one-step reads, drop setToOmFile ([#299](https://github.com/open-meteo/weather-map-layer/issues/299))

### Features

* atomic one-step reads, drop setToOmFile ([#299](https://github.com/open-meteo/weather-map-layer/issues/299)) ([fa6dc3a](https://github.com/open-meteo/weather-map-layer/commit/fa6dc3a3cb2b18a5d076d68d69569b8fa2239748))


### Bug Fixes

* change examples and capture api to new endpoint ([#294](https://github.com/open-meteo/weather-map-layer/issues/294)) ([8d99ad4](https://github.com/open-meteo/weather-map-layer/commit/8d99ad4bbfb885cbf1a3b44fbaa3c860093720ca))

## [0.0.20](https://github.com/open-meteo/weather-map-layer/compare/v0.0.19...v0.0.20) (2026-07-28)


### Features

* add CHMI Aladin  models ([#267](https://github.com/open-meteo/weather-map-layer/issues/267)) ([ca209e7](https://github.com/open-meteo/weather-map-layer/commit/ca209e7410c89c6ce40182c60bf385f7306ce0d3))
* interpolation as option, color blending, added interpolation methods ([#264](https://github.com/open-meteo/weather-map-layer/issues/264)) ([6b99d4d](https://github.com/open-meteo/weather-map-layer/commit/6b99d4d6ac349bbc729c083cf86e5da1ed345af6))


### Bug Fixes

* add file reader type to exports ([#271](https://github.com/open-meteo/weather-map-layer/issues/271)) ([a7a4d82](https://github.com/open-meteo/weather-map-layer/commit/a7a4d829053cc90b8587bdf4c64737f3cff8ebb1))
* add minifying for cjs and mjs ([34dbf6a](https://github.com/open-meteo/weather-map-layer/commit/34dbf6aea393c0e8c0f13055bbad03a19b78df17))
* cams eu domain ([#209](https://github.com/open-meteo/weather-map-layer/issues/209)) ([7888ba4](https://github.com/open-meteo/weather-map-layer/commit/7888ba44303f074b46e74e9fbb855f7e32ecbf69))
* correct export paths ([#252](https://github.com/open-meteo/weather-map-layer/issues/252)) ([cb8d22d](https://github.com/open-meteo/weather-map-layer/commit/cb8d22d92754e7060c04ec20eaa7ddf0f104e57c))
* correct GEM model strings ([#261](https://github.com/open-meteo/weather-map-layer/issues/261)) ([27ee616](https://github.com/open-meteo/weather-map-layer/commit/27ee6164f301b7ad58c57cf856c40b26300a4062))
* correct interpolation method popup ([4a13836](https://github.com/open-meteo/weather-map-layer/commit/4a1383675a9a3f623a54056b551b5cb66757e69a))
* export getCachedResolvedClipping ([#235](https://github.com/open-meteo/weather-map-layer/issues/235)) ([e65e070](https://github.com/open-meteo/weather-map-layer/commit/e65e07029794285a64ec19f5f96e0e0c18a3e539))
* hoist constant trig out of rotated-latlon and laea projections ([#281](https://github.com/open-meteo/weather-map-layer/issues/281)) ([aa0d565](https://github.com/open-meteo/weather-map-layer/commit/aa0d56526d436cf8b59d22136a301e6092e6d87a))
* hoist lon calculation outside of lat loop ([#275](https://github.com/open-meteo/weather-map-layer/issues/275)) ([30a2830](https://github.com/open-meteo/weather-map-layer/commit/30a2830cefb41372409e21086daae5dbc0614f75))
* improve color scales ([#190](https://github.com/open-meteo/weather-map-layer/issues/190)) ([42cedad](https://github.com/open-meteo/weather-map-layer/commit/42cedad03b3c94505f4241690ec877ebe2ea89e0))
* knmi update interval ([#270](https://github.com/open-meteo/weather-map-layer/issues/270)) ([dfb794f](https://github.com/open-meteo/weather-map-layer/commit/dfb794f53ef7e9fb10918a5ccb8ec4cee1549d60))
* missing changes and old version in example file ([#259](https://github.com/open-meteo/weather-map-layer/issues/259)) ([1f157ef](https://github.com/open-meteo/weather-map-layer/commit/1f157ef5a35a6c10660340d6cbe7c22341f68c16))
* non blocking tilejson ([#272](https://github.com/open-meteo/weather-map-layer/issues/272)) ([8d1cfc5](https://github.com/open-meteo/weather-map-layer/commit/8d1cfc510e0bf8a269e8d8712cd56a3ec805cb1f))
* remove unused exports from index ([#245](https://github.com/open-meteo/weather-map-layer/issues/245)) ([f9ca176](https://github.com/open-meteo/weather-map-layer/commit/f9ca1768e680b7f0236ad8921c8b1f7f42632ccb))
* support endpoints without data_spatial ([#285](https://github.com/open-meteo/weather-map-layer/issues/285)) ([f95a862](https://github.com/open-meteo/weather-map-layer/commit/f95a862c3eef7a6d0998de9c322bf0e31a97c4bd))
* update to rolldown vite v8 and ts v6 ([#246](https://github.com/open-meteo/weather-map-layer/issues/246)) ([46c4f2f](https://github.com/open-meteo/weather-map-layer/commit/46c4f2f06f1ede0ec30f2b5b19e38dea47403685))

## [0.0.19](https://github.com/open-meteo/weather-map-layer/compare/v0.0.18...v0.0.19) (2026-04-13)


### Bug Fixes

* temp. revert to vite 7 / ts 5 / rollup ([#230](https://github.com/open-meteo/weather-map-layer/issues/230)) ([819fc39](https://github.com/open-meteo/weather-map-layer/commit/819fc3964b0d3830c1ecbbb8128cdd0af01ee06c))

## [0.0.18](https://github.com/open-meteo/weather-map-layer/compare/v0.0.17...v0.0.18) (2026-04-13)


### Bug Fixes

* vite 8 type generation ([#228](https://github.com/open-meteo/weather-map-layer/issues/228)) ([ecab418](https://github.com/open-meteo/weather-map-layer/commit/ecab41816fbdb9a2f5c4b1d7d076ec277f376cc4))

## [0.0.17](https://github.com/open-meteo/weather-map-layer/compare/v0.0.16...v0.0.17) (2026-04-13)


### Features

* add geosphere austria model to domains ([572d216](https://github.com/open-meteo/weather-map-layer/commit/572d216a3bc3108b6762fc78fd14f23a223a9645))
* clipping with geojson ([#166](https://github.com/open-meteo/weather-map-layer/issues/166)) ([389705e](https://github.com/open-meteo/weather-map-layer/commit/389705e5896d69fe125a1720cfe5b9fa7804ec74))
* make generateGridPoints compatible with all types of grids ([#169](https://github.com/open-meteo/weather-map-layer/issues/169)) ([46630b4](https://github.com/open-meteo/weather-map-layer/commit/46630b48c8dd3996d32131cbc5ea83608f056f7f))
* popup example ([#211](https://github.com/open-meteo/weather-map-layer/issues/211)) ([4e8d189](https://github.com/open-meteo/weather-map-layer/commit/4e8d18923f22005d3bc470ebbc071502f23ba63d))
* rename package ([#213](https://github.com/open-meteo/weather-map-layer/issues/213)) ([8e2dcc8](https://github.com/open-meteo/weather-map-layer/commit/8e2dcc8fc32b18d59c79a9d39b02dffe43a9d501))
* rename umd global variable ([#217](https://github.com/open-meteo/weather-map-layer/issues/217)) ([de58c5b](https://github.com/open-meteo/weather-map-layer/commit/de58c5b34b033b3e4076c03941cda8bdf5c48262))


### Bug Fixes

* change last names to new repo name ([#222](https://github.com/open-meteo/weather-map-layer/issues/222)) ([e7428cf](https://github.com/open-meteo/weather-map-layer/commit/e7428cfd2e7dd9c780c79c0bef0f4c8968ed8cd5))
* change to tilejson v3 ([#221](https://github.com/open-meteo/weather-map-layer/issues/221)) ([095b66d](https://github.com/open-meteo/weather-map-layer/commit/095b66d450102dbbac1fa809a295624abc0a0977))
* rm big tile snapping in favour of smaller tile snapping ([#227](https://github.com/open-meteo/weather-map-layer/issues/227)) ([830e9a8](https://github.com/open-meteo/weather-map-layer/commit/830e9a8f0015fe5c053c21f2a97b60ca3592b6de))

## [0.0.16](https://github.com/open-meteo/weather-map-layer/compare/v0.0.15...v0.0.16) (2026-03-19)


### Features

* add adapters for other map libraries ([#200](https://github.com/open-meteo/weather-map-layer/issues/200)) ([130f32a](https://github.com/open-meteo/weather-map-layer/commit/130f32ad4ebbdcc4ec96c312116f1601eeee8fd5))


### Bug Fixes

* ecmwf_ifs model_interval definition ([7943ef3](https://github.com/open-meteo/weather-map-layer/commit/7943ef32a6f5774b85446d53b4a7cbaed4017027))
* extract maplibre object from `bounds.ts` ([#196](https://github.com/open-meteo/weather-map-layer/issues/196)) ([0cda83c](https://github.com/open-meteo/weather-map-layer/commit/0cda83c44f9f0a0ba2de3b2707268dcdb0524a8f))
* relative path for local development script ([#207](https://github.com/open-meteo/weather-map-layer/issues/207)) ([b6d7bc4](https://github.com/open-meteo/weather-map-layer/commit/b6d7bc4ee692e797905efac35ae53b32cad599f0))
* update eslint config to v10 ([#203](https://github.com/open-meteo/weather-map-layer/issues/203)) ([f4e106e](https://github.com/open-meteo/weather-map-layer/commit/f4e106ea7aad61e9231ac47aa1f038a793c9708e))

## [0.0.15](https://github.com/open-meteo/weather-map-layer/compare/v0.0.14...v0.0.15) (2026-02-18)


### Bug Fixes

* detached array buffer ([5c2dfa0](https://github.com/open-meteo/weather-map-layer/commit/5c2dfa01e43ee2d6746f67f09ebb8857d0e029e6))

## [0.0.14](https://github.com/open-meteo/weather-map-layer/compare/v0.0.13...v0.0.14) (2026-02-18)


### Features

* Add GraphCast AIGFS and HGEFS ([#159](https://github.com/open-meteo/weather-map-layer/issues/159)) ([c93abc5](https://github.com/open-meteo/weather-map-layer/commit/c93abc52d06c9b762429201459cce88a72974d9d))
* Add missing domains, and variables ([#162](https://github.com/open-meteo/weather-map-layer/issues/162)) ([4b640b7](https://github.com/open-meteo/weather-map-layer/commit/4b640b7d54f9fa4013ef2349305fb69afb5d9b15))
* Cache adaptions ([#167](https://github.com/open-meteo/weather-map-layer/issues/167)) ([50e71de](https://github.com/open-meteo/weather-map-layer/commit/50e71de6e04925f14971241eeb11fc7eb864071c))
* Change background styles to OM tiles endpoint ([#171](https://github.com/open-meteo/weather-map-layer/issues/171)) ([4d1fccf](https://github.com/open-meteo/weather-map-layer/commit/4d1fccf3b5048afa6ed8fd09bdaf6c5c43e8048a))
* HMR ([#181](https://github.com/open-meteo/weather-map-layer/issues/181)) ([6c47f14](https://github.com/open-meteo/weather-map-layer/commit/6c47f14a79fbc7536574da6fe19ef85ba401f3bf))
* Implement AbortController ([#96](https://github.com/open-meteo/weather-map-layer/issues/96)) ([5769052](https://github.com/open-meteo/weather-map-layer/commit/576905283015f28ba389ae3768724929924f173d))


### Bug Fixes

* Correct attribution ([#175](https://github.com/open-meteo/weather-map-layer/issues/175)) ([684af9b](https://github.com/open-meteo/weather-map-layer/commit/684af9b487aa94309c96d98d8a2f30c71278ef44))
* liveserver is dev dependency ([928f948](https://github.com/open-meteo/weather-map-layer/commit/928f9482b7ff3e86e89fac9cf8d807955cee0cc2))
* Remove resolution option ([#179](https://github.com/open-meteo/weather-map-layer/issues/179)) ([08f3ee1](https://github.com/open-meteo/weather-map-layer/commit/08f3ee145c368c8aa0af5da19ef8f14073ff7c38))
* remove separate tile key ([#168](https://github.com/open-meteo/weather-map-layer/issues/168)) ([2d668e8](https://github.com/open-meteo/weather-map-layer/commit/2d668e88e1f698fc676f3473bc5c1e2b010b8fc0))
* Update packages in examples ([#176](https://github.com/open-meteo/weather-map-layer/issues/176)) ([f9a0ad6](https://github.com/open-meteo/weather-map-layer/commit/f9a0ad6fa6eb106d7b37007afce1092fcd4666ef))

## [0.0.13](https://github.com/open-meteo/weather-map-layer/compare/v0.0.12...v0.0.13) (2026-01-15)


### Features

* Automatic partial requests via updateCurrentBounds hook ([#146](https://github.com/open-meteo/weather-map-layer/issues/146)) ([e833243](https://github.com/open-meteo/weather-map-layer/commit/e8332430d1fdab19e9615f4f2863ceba2ef1f227))


### Bug Fixes

* Interpolation across dateline ([#148](https://github.com/open-meteo/weather-map-layer/issues/148)) ([6ad0355](https://github.com/open-meteo/weather-map-layer/commit/6ad03559d80258d9ef5709ad6e62402a0b6ae959))
* remove assertion for valid om urls ([#153](https://github.com/open-meteo/weather-map-layer/issues/153)) ([bd46b31](https://github.com/open-meteo/weather-map-layer/commit/bd46b31eff97568f2b03f6e016336bbfcae71854))

## [0.0.12](https://github.com/open-meteo/weather-map-layer/compare/v0.0.11...v0.0.12) (2026-01-07)


### Features

* Boundary clipping ([#91](https://github.com/open-meteo/weather-map-layer/issues/91)) ([9185ef6](https://github.com/open-meteo/weather-map-layer/commit/9185ef690b59fa3e3aa2ccbddcea9e6135331498))


### Bug Fixes

* Capture API requests on every tile ([#142](https://github.com/open-meteo/weather-map-layer/issues/142)) ([3b116a2](https://github.com/open-meteo/weather-map-layer/commit/3b116a26a15e5f85b44224fb311de72bdc10e797))

## [0.0.11](https://github.com/open-meteo/weather-map-layer/compare/v0.0.10...v0.0.11) (2025-12-30)


### Bug Fixes

* Correctly normalize longitude values everywhere ([#138](https://github.com/open-meteo/weather-map-layer/issues/138)) ([f845bd8](https://github.com/open-meteo/weather-map-layer/commit/f845bd88575e5bb1927f164ddad27eedb392a515))

## [0.0.10](https://github.com/open-meteo/weather-map-layer/compare/v0.0.9...v0.0.10) (2025-12-22)


### Features

* 3 point interpolation for gaussian grid ([#133](https://github.com/open-meteo/weather-map-layer/issues/133)) ([42cc2ac](https://github.com/open-meteo/weather-map-layer/commit/42cc2ac87e1e237fe866b8921e2e4ce50e3cfdd9))
* Add codecov ([#127](https://github.com/open-meteo/weather-map-layer/issues/127)) ([29ad165](https://github.com/open-meteo/weather-map-layer/commit/29ad165825bfe54913974c81e76cdc042500f475))
* Longitude wrapping for regular grids ([#132](https://github.com/open-meteo/weather-map-layer/issues/132)) ([8cbaf4a](https://github.com/open-meteo/weather-map-layer/commit/8cbaf4a5d14642cd7d1d3c5cca7b78f8892defd4))
* More flexible domain discovery ([#135](https://github.com/open-meteo/weather-map-layer/issues/135)) ([f69dd51](https://github.com/open-meteo/weather-map-layer/commit/f69dd51d3172e51cef380d8016e9eaec3571fdf4))


### Bug Fixes

* Add codecov dependenies ([#128](https://github.com/open-meteo/weather-map-layer/issues/128)) ([151af93](https://github.com/open-meteo/weather-map-layer/commit/151af930424fb3504cc2916f779ab2e2cc54ef1a))
* Add opacity to paint property in examples ([#130](https://github.com/open-meteo/weather-map-layer/issues/130)) ([9bbaaa8](https://github.com/open-meteo/weather-map-layer/commit/9bbaaa8c5ab67bf4003495096e5c79ec92d1cb72))
* Attempt to slice on null ([#131](https://github.com/open-meteo/weather-map-layer/issues/131)) ([3d929ac](https://github.com/open-meteo/weather-map-layer/commit/3d929ac9373d1201dcf2eee39c174ceac449a371))
* Interpolation artifacts due to numerical instabilities ([#120](https://github.com/open-meteo/weather-map-layer/issues/120)) ([2311906](https://github.com/open-meteo/weather-map-layer/commit/2311906b83df65810ef692a9a8a43c2ec1505c31))
* Outdated mapbox layer version in examples ([#134](https://github.com/open-meteo/weather-map-layer/issues/134)) ([bea2ae1](https://github.com/open-meteo/weather-map-layer/commit/bea2ae15744edf50d9666f5e461dc68084ce4276))

## [0.0.9](https://github.com/open-meteo/weather-map-layer/compare/v0.0.8...v0.0.9) (2025-12-15)


### Features

* Add combined variable example ([#103](https://github.com/open-meteo/weather-map-layer/issues/103)) ([c4ceed3](https://github.com/open-meteo/weather-map-layer/commit/c4ceed36bf679d323b2224d07e24f09db7a5f605))
* Add darkmode example ([#104](https://github.com/open-meteo/weather-map-layer/issues/104)) ([294d1ad](https://github.com/open-meteo/weather-map-layer/commit/294d1ad3ea09e5edef9018ede39d36a4788c426c))
* Add missing variable labels and remove variable type ([#105](https://github.com/open-meteo/weather-map-layer/issues/105)) ([6c576e7](https://github.com/open-meteo/weather-map-layer/commit/6c576e746a9b0f2d8f60f2411fd3a11791e09025))
* Custom contouring intervals and contouring intervals on breakpoints ([#116](https://github.com/open-meteo/weather-map-layer/issues/116)) ([132e3a8](https://github.com/open-meteo/weather-map-layer/commit/132e3a805376b0ebbf328ff1595e7e68a268998d))
* Improve reader derivation rules for values and directions ([#99](https://github.com/open-meteo/weather-map-layer/issues/99)) ([3722506](https://github.com/open-meteo/weather-map-layer/commit/3722506b2cbfd3902a8618d1145697b44633b692))
* Improve `time_interval` and `model_interval` of Domain type ([#100](https://github.com/open-meteo/weather-map-layer/issues/100)) ([5d383a1](https://github.com/open-meteo/weather-map-layer/commit/5d383a176e33113d2b7e2e196bf25266ab50d7f2))
* Rework colorscales ([#79](https://github.com/open-meteo/weather-map-layer/issues/79)) ([f9a75f4](https://github.com/open-meteo/weather-map-layer/commit/f9a75f42340f351708fcac17840169d429fac5bb)) ([#110](https://github.com/open-meteo/weather-map-layer/issues/110)) ([248950a](https://github.com/open-meteo/weather-map-layer/commit/248950a5d6d5fea43941b3d03c5b030a63827009))


### Bug Fixes

* Await `ensureData` before `getTileJson` ([#113](https://github.com/open-meteo/weather-map-layer/issues/113)) ([12a12e1](https://github.com/open-meteo/weather-map-layer/commit/12a12e18558a1dfa9c2c1d0223dd18b692783bef))
* Change readme examples to capture api ([7c0b06a](https://github.com/open-meteo/weather-map-layer/commit/7c0b06af6930aa1142a8bbc4f527f3fb57857dce))

## [0.0.8](https://github.com/open-meteo/weather-map-layer/compare/v0.0.7...v0.0.8) (2025-12-02)


### Features

* Add GEM HRDPS West & ECMWF WAM + 0.25 ([e1035b7](https://github.com/open-meteo/weather-map-layer/commit/e1035b75ee6bfe4b941c1d16e99952a4f4af0ccb))
* Add GFS Wave 025 ([5169f48](https://github.com/open-meteo/weather-map-layer/commit/5169f482b171addefdfb3f9c16f9430461d50133))
* Isolate state of different variables ([#85](https://github.com/open-meteo/weather-map-layer/issues/85)) ([5a5bca8](https://github.com/open-meteo/weather-map-layer/commit/5a5bca850c94b80e13de100a2c128c114f1b8493))
* run lint during ci ([#83](https://github.com/open-meteo/weather-map-layer/issues/83)) ([29fd82e](https://github.com/open-meteo/weather-map-layer/commit/29fd82e37e9690138f88987c74e0fdf93dda34da))


### Bug Fixes

* allow 3 point interpolation ([506972a](https://github.com/open-meteo/weather-map-layer/commit/506972af553aeaa3d8e96e73afa8ef61d3ce7568))
* allow 3 point interpolation ([01f4f8b](https://github.com/open-meteo/weather-map-layer/commit/01f4f8b97d43834ae4eb504e03082f49dfe1a2ee))
* arrows with partials ([b47dc63](https://github.com/open-meteo/weather-map-layer/commit/b47dc63177354a34fe2bd118a61ac84fd2dbd5b4))
* broken link in Readme ([48dc374](https://github.com/open-meteo/weather-map-layer/commit/48dc37413bd8593fa0b69255e34ee2917ff36765))
* OMUrl path in examples outdated ([c520b03](https://github.com/open-meteo/weather-map-layer/commit/c520b030342a7c92ee07fe87c8e34f91db720816))
* rename workflow ([d28db6a](https://github.com/open-meteo/weather-map-layer/commit/d28db6a77065fbabfa30e0bb9d48083a79a4bcb1))
* small ellaboration vector sources readme ([0d47c73](https://github.com/open-meteo/weather-map-layer/commit/0d47c737471d1b859b54f5023bfaa8eaf23f7aa5))
* update unplugin-dts to latest beta ([367dc6d](https://github.com/open-meteo/weather-map-layer/commit/367dc6d377fa5e5e3469836495c6d6713e735dde))

## [0.0.7](https://github.com/open-meteo/weather-map-layer/compare/v0.0.6...v0.0.7) (2025-11-12)


### Features

* add GFS Wave ([f82775d](https://github.com/open-meteo/weather-map-layer/commit/f82775d6d801ccf0b542ed6762bec12442978541))


### Bug Fixes

* ranges ([102570a](https://github.com/open-meteo/weather-map-layer/commit/102570adc386ecc5e79f4421342f40c2f12ab40a))
* reenable minify ([9fe90d0](https://github.com/open-meteo/weather-map-layer/commit/9fe90d079902258852d1271ac63fc279467c640e))

## [0.0.6](https://github.com/open-meteo/weather-map-layer/compare/v0.0.5...v0.0.6) (2025-11-03)


### Features

* Add new seasonal data sources SEAS5 and EC46 from ECMWF ([ba178b0](https://github.com/open-meteo/weather-map-layer/commit/ba178b0911854dfb45521acdd2660fe57f1f0058))
* script to generate color scales ([#67](https://github.com/open-meteo/weather-map-layer/issues/67)) ([1c565e3](https://github.com/open-meteo/weather-map-layer/commit/1c565e36019952c1e38714558c60ae342fa352ef))
* Wind arrows from arrayBuffer ([fe76420](https://github.com/open-meteo/weather-map-layer/commit/fe764205d3c680a440bd474a328a37d14bf04859))


### Bug Fixes

* add marker for all examples and catch all in config ([f8c9b5a](https://github.com/open-meteo/weather-map-layer/commit/f8c9b5a257ed92be9d3b97a6666794428f8361fb))
* comment wrap for readme ([2efc058](https://github.com/open-meteo/weather-map-layer/commit/2efc058ef648c170fdf04a2c537b431a6822cca6))
* explicit defintions in extra files release please ([4bae205](https://github.com/open-meteo/weather-map-layer/commit/4bae205c3378b94e7b47840dc5debab35508dd6e))
* link in readme is not correct ([#71](https://github.com/open-meteo/weather-map-layer/issues/71)) ([4a81823](https://github.com/open-meteo/weather-map-layer/commit/4a81823ee909b21e4a1a20f9495c86e974058dc8))
* try cathcall with extension ([78a1fca](https://github.com/open-meteo/weather-map-layer/commit/78a1fca271348f45c1b1a51b1ac7fd9a8ef7d618))

## [0.0.5](https://github.com/open-meteo/weather-map-layer/compare/v0.0.4...v0.0.5) (2025-10-31)


### Features

* better tests and type safety for projected grids ([#68](https://github.com/open-meteo/weather-map-layer/issues/68)) ([fb565a1](https://github.com/open-meteo/weather-map-layer/commit/fb565a19a96d8ed4ab131803404803e25bfc7540))
* cleanup projections ([#58](https://github.com/open-meteo/weather-map-layer/issues/58)) ([e2b011a](https://github.com/open-meteo/weather-map-layer/commit/e2b011a361f775bd65d866341f2164364357829e))


### Bug Fixes

* eslint setup ([#59](https://github.com/open-meteo/weather-map-layer/issues/59)) ([4a100d4](https://github.com/open-meteo/weather-map-layer/commit/4a100d4ad4f8f8ea3d150373e3afefa1f4deaf03))
* umd file name ([130f9e8](https://github.com/open-meteo/weather-map-layer/commit/130f9e83171321a42931ec0ddbdf7318b5bc1fca))

## [0.0.4](https://github.com/open-meteo/weather-map-layer/compare/v0.0.3...v0.0.4) (2025-10-28)

### Features

- simplify omaps reader interface ([48d81c7](https://github.com/open-meteo/weather-map-layer/commit/48d81c7750bf2e054849feb9362a13e0be08bb7b))
- Transfer buffer after worker process ([d222d54](https://github.com/open-meteo/weather-map-layer/commit/d222d543c3a6ac8ae5e07bc0673962a3fddf54ce))

### Bug Fixes

- detached buffer during contouring in worker ([64224f6](https://github.com/open-meteo/weather-map-layer/commit/64224f67b37f18a5ed0de30841948dd549221ba9))
- detached buffer during contouring in worker ([b2d2eaf](https://github.com/open-meteo/weather-map-layer/commit/b2d2eafd4158614a30829c9cf15b67e5ff9500c0))
- inconsistent colorscales between chrome and firefox ([3eac2e2](https://github.com/open-meteo/weather-map-layer/commit/3eac2e2c08c943f91a4cb50d488fb1365993f8ff))
- inconsistent colorscales between chrome and firefox ([c847469](https://github.com/open-meteo/weather-map-layer/commit/c847469be7a5e1693cf68ad8dec4ae930e7da1bd))
- Temporary fix for the dates in examples ([10a2671](https://github.com/open-meteo/weather-map-layer/commit/10a2671f73147b43c75d8595f2494842b45d4e1d))

## [0.0.3](https://github.com/open-meteo/weather-map-layer/compare/v0.0.2...v0.0.3) (2025-10-23)

### Features

- Contouring for pressure maps ([1052a1a](https://github.com/open-meteo/weather-map-layer/commit/1052a1a7e2551e278ffa09f584c2514c2b73904b))
- Typed omProtocol settings object ([7439ee7](https://github.com/open-meteo/weather-map-layer/commit/7439ee7037a3e7d0f6f112b003ad1e7283b6f9c3))

### Bug Fixes

- Move getIndexAndFractions outside of worker ([2ec1fd6](https://github.com/open-meteo/weather-map-layer/commit/2ec1fd641b0a008e1840aecf542796d205f7ce3e))
- release please publish step ([dec7921](https://github.com/open-meteo/weather-map-layer/commit/dec792199a0efcb1af620dedf754bfe4a6019eee))
- wrap longitude ([1f50d79](https://github.com/open-meteo/weather-map-layer/commit/1f50d79f921f2f30f69cccc1b011f4c3b6d1c462))

## [0.0.2](https://github.com/open-meteo/weather-map-layer/compare/v0.0.1...v0.0.2) (2025-10-21)

### Bug Fixes

- Expose gaussian ([18b644d](https://github.com/open-meteo/weather-map-layer/commit/18b644d8e318a868fc4bfdeb613528c47d548dfb))

## 0.0.1 (2025-10-21)

### Features

- Support Gaussian grids like O1280 for IFS HRES ([50f30ed](https://github.com/open-meteo/weather-map-layer/commit/50f30edf89a9f06808a13c4240112bf8755a862c))
- Support Gaussian grids like O1280 for IFS HRES ([aa18946](https://github.com/open-meteo/weather-map-layer/commit/aa1894617c101649b5ddedf4c63b0e47048f435d))

### Bug Fixes

- add test workflow ([3308b28](https://github.com/open-meteo/weather-map-layer/commit/3308b2876af2edabcc464bc199c0b7018c6031f7))
- Arrow with offscreen canvas ([453bed1](https://github.com/open-meteo/weather-map-layer/commit/453bed1644859a05d361202e2d7c5f73a172ac97))
- Expose all functions ([740060f](https://github.com/open-meteo/weather-map-layer/commit/740060f5319e63cc9729d6d4b37bec563c1565c3))
- fastAtan2 special values ([e0ce642](https://github.com/open-meteo/weather-map-layer/commit/e0ce64221ff6e110ccdccc0c106155807f2051f4))
- initial release version is 0.0.1 ([8bb0824](https://github.com/open-meteo/weather-map-layer/commit/8bb08244f35053b9839269d439e71f16461aa57c))
- negative lon values ([b5381b9](https://github.com/open-meteo/weather-map-layer/commit/b5381b9f2d6580b575ead90d5f2214ca0897d5a4))
- release please config ([a6a0491](https://github.com/open-meteo/weather-map-layer/commit/a6a04913831d20267931456b5bc9e7b491bc0f34))
- release please manifest version ([28e4a72](https://github.com/open-meteo/weather-map-layer/commit/28e4a725b3461a79d4839234b5ae5eeac8291dd3))
- Wind values for ifs hres ([07ed3e5](https://github.com/open-meteo/weather-map-layer/commit/07ed3e5fd9ca8d5d58166619c461c3294e5861e8))
