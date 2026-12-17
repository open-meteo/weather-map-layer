# Changelog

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

* add ts 7 guard for dependabot ([#374](https://github.com/open-meteo/weather-map-layer/issues/374)) ([bd78167](https://github.com/open-meteo/weather-map-layer/commit/bd78167172aa46768f4cd0894e5432cdb848bca7))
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
* bump @openmeteo/filereader ([#327](https://github.com/open-meteo/weather-map-layer/issues/327)) ([a88e048](https://github.com/open-meteo/weather-map-layer/commit/a88e0488602da4d32b2fa2707d19fcfd0fd9f620))
* bump the openmeteo group across 1 directory with 10 updates ([#298](https://github.com/open-meteo/weather-map-layer/issues/298)) ([4a5ab56](https://github.com/open-meteo/weather-map-layer/commit/4a5ab5698d62041e72846cdc5a8f8cdde36b5142))
* bump the openmeteo group with 14 updates ([#313](https://github.com/open-meteo/weather-map-layer/issues/313)) ([707d734](https://github.com/open-meteo/weather-map-layer/commit/707d7341172acc7315618511baa1002ba0d9bf3d))
* bump the openmeteo group with 4 updates ([#323](https://github.com/open-meteo/weather-map-layer/issues/323)) ([28e174a](https://github.com/open-meteo/weather-map-layer/commit/28e174a8d484a193e9ca40f9438f10985cee6a30))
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
* bump @types/node from 25.6.2 to 25.7.0 in the openmeteo group ([#249](https://github.com/open-meteo/weather-map-layer/issues/249)) ([d9042e4](https://github.com/open-meteo/weather-map-layer/commit/d9042e4f6c2c370a1946ccd683ff8a2f0e6aeb33))
* bump @types/node from 25.9.0 to 26.0.0 in the openmeteo group ([#269](https://github.com/open-meteo/weather-map-layer/issues/269)) ([ec86a47](https://github.com/open-meteo/weather-map-layer/commit/ec86a477836a2328554b6669e6229fb743504cd7))
* bump actions/checkout from 6 to 6.0.2 ([#256](https://github.com/open-meteo/weather-map-layer/issues/256)) ([f8aefe8](https://github.com/open-meteo/weather-map-layer/commit/f8aefe88c99e23f4f7cb982d55a1c7433bf2747a))
* bump actions/checkout from 6.0.2 to 6.0.3 ([#262](https://github.com/open-meteo/weather-map-layer/issues/262)) ([f9d0502](https://github.com/open-meteo/weather-map-layer/commit/f9d0502730ad41223abf95ed141817a31f3cdbbc))
* bump actions/checkout from 6.0.3 to 7.0.0 ([#268](https://github.com/open-meteo/weather-map-layer/issues/268)) ([7ee4684](https://github.com/open-meteo/weather-map-layer/commit/7ee468498f651190c16969842a63e40ecb19f522))
* bump actions/checkout from 7.0.0 to 7.0.1 ([#289](https://github.com/open-meteo/weather-map-layer/issues/289)) ([b45a975](https://github.com/open-meteo/weather-map-layer/commit/b45a9757fc81c9712d9a9a9afc1047467b8a9484))
* bump actions/setup-node from 6 to 6.3.0 ([#238](https://github.com/open-meteo/weather-map-layer/issues/238)) ([80a637c](https://github.com/open-meteo/weather-map-layer/commit/80a637c134df7af42a62d73f67e2dff64abb7cc5))
* bump actions/setup-node from 6.3.0 to 6.4.0 ([#240](https://github.com/open-meteo/weather-map-layer/issues/240)) ([208c638](https://github.com/open-meteo/weather-map-layer/commit/208c638b0c27a51ee6f93c73b5797c25e67b1f3e))
* bump actions/setup-node from 6.4.0 to 7.0.0 ([#286](https://github.com/open-meteo/weather-map-layer/issues/286)) ([e651cc1](https://github.com/open-meteo/weather-map-layer/commit/e651cc1b0dae06ceec6f8827b217289bab3075d7))
* bump codecov/codecov-action from 6 to 6.0.1 ([#253](https://github.com/open-meteo/weather-map-layer/issues/253)) ([85bd3c0](https://github.com/open-meteo/weather-map-layer/commit/85bd3c086374c140ba79262da35ae6196d95671a))
* bump codecov/codecov-action from 6.0.1 to 7.0.0 ([#263](https://github.com/open-meteo/weather-map-layer/issues/263)) ([6f89b97](https://github.com/open-meteo/weather-map-layer/commit/6f89b9715ceaee60ef7a32518a6fc7c82b9c1315))
* bump googleapis/release-please-action from 4 to 4.4.1 ([#241](https://github.com/open-meteo/weather-map-layer/issues/241)) ([12eeb65](https://github.com/open-meteo/weather-map-layer/commit/12eeb657f8eb6014fac83422d1266813edae14b8))
* bump googleapis/release-please-action from 4.4.1 to 5.0.0 ([#243](https://github.com/open-meteo/weather-map-layer/issues/243)) ([ba120dd](https://github.com/open-meteo/weather-map-layer/commit/ba120dded0f4f2f9afc3a9ba3b22831e62403be5))
* bump the openmeteo group with 2 updates ([#284](https://github.com/open-meteo/weather-map-layer/issues/284)) ([7ccee54](https://github.com/open-meteo/weather-map-layer/commit/7ccee541af512b930656e83466b123ab36742bf5))
* bump the openmeteo group with 3 updates ([#254](https://github.com/open-meteo/weather-map-layer/issues/254)) ([a393e6f](https://github.com/open-meteo/weather-map-layer/commit/a393e6f60ff614bfa0cf2ed07a2ecb496a2b5607))
* bump the openmeteo group with 3 updates ([#255](https://github.com/open-meteo/weather-map-layer/issues/255)) ([909939c](https://github.com/open-meteo/weather-map-layer/commit/909939ccb6fb0e19ecee399c163ab0aa91993af6))
* bump the openmeteo group with 3 updates ([#257](https://github.com/open-meteo/weather-map-layer/issues/257)) ([9f58021](https://github.com/open-meteo/weather-map-layer/commit/9f58021b9e09fb3206d14ba23f6f1ffb6dd04d01))
* bump the openmeteo group with 4 updates ([#265](https://github.com/open-meteo/weather-map-layer/issues/265)) ([e65d690](https://github.com/open-meteo/weather-map-layer/commit/e65d69040f66215b46254c14eba1acfc0aa7af31))
* bump the openmeteo group with 7 updates ([#276](https://github.com/open-meteo/weather-map-layer/issues/276)) ([afd61c1](https://github.com/open-meteo/weather-map-layer/commit/afd61c1bc9cbb18c008b6d7244e9f74578e2fda9))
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

* bump codecov/codecov-action from 5 to 6 ([#224](https://github.com/open-meteo/weather-map-layer/issues/224)) ([48a2cb7](https://github.com/open-meteo/weather-map-layer/commit/48a2cb714c893c4ed7d135cfc25aad5c02a4c88f))
* bump the openmeteo group with 2 updates ([#223](https://github.com/open-meteo/weather-map-layer/issues/223)) ([568cc2c](https://github.com/open-meteo/weather-map-layer/commit/568cc2cffd8e4c757d635b91c955ca1fcb0d6027))
* bump the openmeteo group with 8 updates ([#218](https://github.com/open-meteo/weather-map-layer/issues/218)) ([bb7064d](https://github.com/open-meteo/weather-map-layer/commit/bb7064dc6c498ad4208a51217257f78391bab0f4))
* bump typescript from 5.9.3 to 6.0.2 in the openmeteo group ([#225](https://github.com/open-meteo/weather-map-layer/issues/225)) ([4b7a67e](https://github.com/open-meteo/weather-map-layer/commit/4b7a67e30d1ba63651a3fdc180e2e6b7084645e5))
* change last names to new repo name ([#222](https://github.com/open-meteo/weather-map-layer/issues/222)) ([e7428cf](https://github.com/open-meteo/weather-map-layer/commit/e7428cfd2e7dd9c780c79c0bef0f4c8968ed8cd5))
* change to tilejson v3 ([#221](https://github.com/open-meteo/weather-map-layer/issues/221)) ([095b66d](https://github.com/open-meteo/weather-map-layer/commit/095b66d450102dbbac1fa809a295624abc0a0977))
* rm big tile snapping in favour of smaller tile snapping ([#227](https://github.com/open-meteo/weather-map-layer/issues/227)) ([830e9a8](https://github.com/open-meteo/weather-map-layer/commit/830e9a8f0015fe5c053c21f2a97b60ca3592b6de))

## [0.0.16](https://github.com/open-meteo/weather-map-layer/compare/v0.0.15...v0.0.16) (2026-03-19)


### Features

* add adapters for other map libraries ([#200](https://github.com/open-meteo/weather-map-layer/issues/200)) ([130f32a](https://github.com/open-meteo/weather-map-layer/commit/130f32ad4ebbdcc4ec96c312116f1601eeee8fd5))


### Bug Fixes

* bump globals from 17.3.0 to 17.4.0 in the openmeteo group ([#208](https://github.com/open-meteo/weather-map-layer/issues/208)) ([11c92d8](https://github.com/open-meteo/weather-map-layer/commit/11c92d81152f91f40702d4ec86a9489310d931dd))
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

* bump globals from 17.0.0 to 17.1.0 in the openmeteo group ([#163](https://github.com/open-meteo/weather-map-layer/issues/163)) ([5814260](https://github.com/open-meteo/weather-map-layer/commit/58142603ead1a3461da713aa7cd81258ad22a0aa))
* bump openmeteo/file-reader ([1a36289](https://github.com/open-meteo/weather-map-layer/commit/1a3628915cf22141b9272206d184bb6d514242db))
* bump the openmeteo group across 1 directory with 5 updates ([#156](https://github.com/open-meteo/weather-map-layer/issues/156)) ([0bd4a39](https://github.com/open-meteo/weather-map-layer/commit/0bd4a399f575f4e34a6b8bd77c84b7eb712eedaf))
* bump the openmeteo group with 6 updates ([#164](https://github.com/open-meteo/weather-map-layer/issues/164)) ([585d378](https://github.com/open-meteo/weather-map-layer/commit/585d3788a37d5768437d21d80a1550dd39eae8e6))
* Correct attribution ([#175](https://github.com/open-meteo/weather-map-layer/issues/175)) ([684af9b](https://github.com/open-meteo/weather-map-layer/commit/684af9b487aa94309c96d98d8a2f30c71278ef44))
* liveserver is dev dependency ([928f948](https://github.com/open-meteo/weather-map-layer/commit/928f9482b7ff3e86e89fac9cf8d807955cee0cc2))
* Remove resolution option ([#179](https://github.com/open-meteo/weather-map-layer/issues/179)) ([08f3ee1](https://github.com/open-meteo/weather-map-layer/commit/08f3ee145c368c8aa0af5da19ef8f14073ff7c38))
* remove separate tile key ([#168](https://github.com/open-meteo/weather-map-layer/issues/168)) ([2d668e8](https://github.com/open-meteo/weather-map-layer/commit/2d668e88e1f698fc676f3473bc5c1e2b010b8fc0))
* Update packages in examples ([#176](https://github.com/open-meteo/weather-map-layer/issues/176)) ([f9a0ad6](https://github.com/open-meteo/weather-map-layer/commit/f9a0ad6fa6eb106d7b37007afce1092fcd4666ef))

## [0.0.13](https://github.com/open-meteo/weather-map-layer/compare/v0.0.12...v0.0.13) (2026-01-15)


### Features

* Automatic partial requests via updateCurrentBounds hook ([#146](https://github.com/open-meteo/weather-map-layer/issues/146)) ([e833243](https://github.com/open-meteo/weather-map-layer/commit/e8332430d1fdab19e9615f4f2863ceba2ef1f227))


### Bug Fixes

* bump the openmeteo group with 4 updates ([#151](https://github.com/open-meteo/weather-map-layer/issues/151)) ([323da34](https://github.com/open-meteo/weather-map-layer/commit/323da34ed37ae493eeae0f160e29f36567a24f17))
* Interpolation across dateline ([#148](https://github.com/open-meteo/weather-map-layer/issues/148)) ([6ad0355](https://github.com/open-meteo/weather-map-layer/commit/6ad03559d80258d9ef5709ad6e62402a0b6ae959))
* remove assertion for valid om urls ([#153](https://github.com/open-meteo/weather-map-layer/issues/153)) ([bd46b31](https://github.com/open-meteo/weather-map-layer/commit/bd46b31eff97568f2b03f6e016336bbfcae71854))

## [0.0.12](https://github.com/open-meteo/weather-map-layer/compare/v0.0.11...v0.0.12) (2026-01-07)


### Features

* Boundary clipping ([#91](https://github.com/open-meteo/weather-map-layer/issues/91)) ([9185ef6](https://github.com/open-meteo/weather-map-layer/commit/9185ef690b59fa3e3aa2ccbddcea9e6135331498))


### Bug Fixes

* Capture API requests on every tile ([#142](https://github.com/open-meteo/weather-map-layer/issues/142)) ([3b116a2](https://github.com/open-meteo/weather-map-layer/commit/3b116a26a15e5f85b44224fb311de72bdc10e797))

## [0.0.11](https://github.com/open-meteo/weather-map-layer/compare/v0.0.10...v0.0.11) (2025-12-30)


### Bug Fixes

* bump the openmeteo group with 4 updates ([#137](https://github.com/open-meteo/weather-map-layer/issues/137)) ([4b134bd](https://github.com/open-meteo/weather-map-layer/commit/4b134bd4a8de82e48fdba72b7757a9ec51a572ab))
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
* Bump maplibre-gl from 5.13.0 to 5.14.0 in the openmeteo group ([#121](https://github.com/open-meteo/weather-map-layer/issues/121)) ([73d4246](https://github.com/open-meteo/weather-map-layer/commit/73d4246e37461c0f05aa73ee8745f45f49a78fa5))
* Bump the openmeteo group with 5 updates ([#136](https://github.com/open-meteo/weather-map-layer/issues/136)) ([c4fe97a](https://github.com/open-meteo/weather-map-layer/commit/c4fe97a62f56d295ea12a6d128b5ab2213e5a004))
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
* Bump tsx from 4.20.6 to 4.21.0 in the openmeteo group ([#106](https://github.com/open-meteo/weather-map-layer/issues/106)) ([a398cdf](https://github.com/open-meteo/weather-map-layer/commit/a398cdfbc3a188ab3c43e85cf9d1351ad369031a))
* Change readme examples to capture api ([7c0b06a](https://github.com/open-meteo/weather-map-layer/commit/7c0b06af6930aa1142a8bbc4f527f3fb57857dce))

## [0.0.8](https://github.com/open-meteo/weather-map-layer/compare/v0.0.7...v0.0.8) (2025-12-02)


### Features

* Add GEM HRDPS West & ECMWF WAM + 0.25 ([e1035b7](https://github.com/open-meteo/weather-map-layer/commit/e1035b75ee6bfe4b941c1d16e99952a4f4af0ccb))
* Add GFS Wave 025 ([5169f48](https://github.com/open-meteo/weather-map-layer/commit/5169f482b171addefdfb3f9c16f9430461d50133))
* Isolate state of different variables ([#85](https://github.com/open-meteo/weather-map-layer/issues/85)) ([5a5bca8](https://github.com/open-meteo/weather-map-layer/commit/5a5bca850c94b80e13de100a2c128c114f1b8493))
* run lint during ci ([#83](https://github.com/open-meteo/weather-map-layer/issues/83)) ([29fd82e](https://github.com/open-meteo/weather-map-layer/commit/29fd82e37e9690138f88987c74e0fdf93dda34da))


### Bug Fixes

* add cooldown for dependabot ([72e9be3](https://github.com/open-meteo/weather-map-layer/commit/72e9be390822cec75f82d43252f6c820e21be656))
* allow 3 point interpolation ([506972a](https://github.com/open-meteo/weather-map-layer/commit/506972af553aeaa3d8e96e73afa8ef61d3ce7568))
* allow 3 point interpolation ([01f4f8b](https://github.com/open-meteo/weather-map-layer/commit/01f4f8b97d43834ae4eb504e03082f49dfe1a2ee))
* arrows with partials ([b47dc63](https://github.com/open-meteo/weather-map-layer/commit/b47dc63177354a34fe2bd118a61ac84fd2dbd5b4))
* broken link in Readme ([48dc374](https://github.com/open-meteo/weather-map-layer/commit/48dc37413bd8593fa0b69255e34ee2917ff36765))
* bump actions/checkout from 5 to 6 ([#94](https://github.com/open-meteo/weather-map-layer/issues/94)) ([6a57852](https://github.com/open-meteo/weather-map-layer/commit/6a5785271743fdce3219193665a50810df6ab4e1))
* bump the openmeteo group with 2 updates ([d5d4d6e](https://github.com/open-meteo/weather-map-layer/commit/d5d4d6ee9030eaff3ba4daaaf8a7e55cd7253ca1))
* bump the openmeteo group with 2 updates ([9c94901](https://github.com/open-meteo/weather-map-layer/commit/9c9490133b5f697ec1f250473539d50975da5585))
* OMUrl path in examples outdated ([c520b03](https://github.com/open-meteo/weather-map-layer/commit/c520b030342a7c92ee07fe87c8e34f91db720816))
* rename workflow ([d28db6a](https://github.com/open-meteo/weather-map-layer/commit/d28db6a77065fbabfa30e0bb9d48083a79a4bcb1))
* small ellaboration vector sources readme ([0d47c73](https://github.com/open-meteo/weather-map-layer/commit/0d47c737471d1b859b54f5023bfaa8eaf23f7aa5))
* update unplugin-dts to latest beta ([367dc6d](https://github.com/open-meteo/weather-map-layer/commit/367dc6d377fa5e5e3469836495c6d6713e735dde))

## [0.0.7](https://github.com/open-meteo/weather-map-layer/compare/v0.0.6...v0.0.7) (2025-11-12)


### Features

* add GFS Wave ([f82775d](https://github.com/open-meteo/weather-map-layer/commit/f82775d6d801ccf0b542ed6762bec12442978541))


### Bug Fixes

* bump the openmeteo group with 3 updates ([50c5bdf](https://github.com/open-meteo/weather-map-layer/commit/50c5bdf0c0ea72e006cec41a21286b9a2345b525))
* bump the openmeteo group with 3 updates ([71efdce](https://github.com/open-meteo/weather-map-layer/commit/71efdce800cf3ecb00a8cd3bf25ea4d7f7f02a2c))
* ranges ([102570a](https://github.com/open-meteo/weather-map-layer/commit/102570adc386ecc5e79f4421342f40c2f12ab40a))
* reenable minify ([9fe90d0](https://github.com/open-meteo/weather-map-layer/commit/9fe90d079902258852d1271ac63fc279467c640e))

## [0.0.6](https://github.com/open-meteo/weather-map-layer/compare/v0.0.5...v0.0.6) (2025-11-03)


### Features

* Add new seasonal data sources SEAS5 and EC46 from ECMWF ([ba178b0](https://github.com/open-meteo/weather-map-layer/commit/ba178b0911854dfb45521acdd2660fe57f1f0058))
* script to generate color scales ([#67](https://github.com/open-meteo/weather-map-layer/issues/67)) ([1c565e3](https://github.com/open-meteo/weather-map-layer/commit/1c565e36019952c1e38714558c60ae342fa352ef))
* Wind arrows from arrayBuffer ([fe76420](https://github.com/open-meteo/weather-map-layer/commit/fe764205d3c680a440bd474a328a37d14bf04859))


### Bug Fixes

* add marker for all examples and catch all in config ([f8c9b5a](https://github.com/open-meteo/weather-map-layer/commit/f8c9b5a257ed92be9d3b97a6666794428f8361fb))
* bump the openmeteo group with 4 updates ([5ee2e00](https://github.com/open-meteo/weather-map-layer/commit/5ee2e00fab73db820655db97ad9e777f84987d4b))
* bump the openmeteo group with 4 updates ([8b4bd12](https://github.com/open-meteo/weather-map-layer/commit/8b4bd12d4cf42db8076a8c47fbe59541c7955c29))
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

- bump the openmeteo group with 2 updates ([bab5e70](https://github.com/open-meteo/weather-map-layer/commit/bab5e70eda3c1627f6545290a8c23d0537c9d5f5))
- bump the openmeteo group with 2 updates ([312896d](https://github.com/open-meteo/weather-map-layer/commit/312896dd74efac24b9d956348ff00d08ae523791))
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
- bump actions/checkout from 4 to 5 ([fab2e3d](https://github.com/open-meteo/weather-map-layer/commit/fab2e3d825e6359aab1049ac91688a0600eb92f6))
- bump actions/checkout from 4 to 5 ([72fbf84](https://github.com/open-meteo/weather-map-layer/commit/72fbf8428ba2527757c435bee53267f822dd0ee3))
- bump actions/setup-node from 4 to 6 ([b6ad5d6](https://github.com/open-meteo/weather-map-layer/commit/b6ad5d6f12e1396206999a2237167b62e47968d9))
- bump actions/setup-node from 4 to 6 ([229bf76](https://github.com/open-meteo/weather-map-layer/commit/229bf76759301c655d1a0f5a37cfa61eea7b9033))
- bump actions/setup-node from 5 to 6 ([7f43162](https://github.com/open-meteo/weather-map-layer/commit/7f43162c407e8455a6d909eec9040bc146853c2c))
- bump actions/setup-node from 5 to 6 ([292cff1](https://github.com/open-meteo/weather-map-layer/commit/292cff163ae3586c15fcd8adb69fc79a23c758c3))
- bump amannn/action-semantic-pull-request from 5.5.3 to 6.1.1 ([8c54ec8](https://github.com/open-meteo/weather-map-layer/commit/8c54ec8d6bf1c4e1f25cf67562f908d690946a71))
- bump amannn/action-semantic-pull-request from 5.5.3 to 6.1.1 ([407c4bd](https://github.com/open-meteo/weather-map-layer/commit/407c4bd582e97cd1db47bc02549538d2c0d5884e))
- Expose all functions ([740060f](https://github.com/open-meteo/weather-map-layer/commit/740060f5319e63cc9729d6d4b37bec563c1565c3))
- fastAtan2 special values ([e0ce642](https://github.com/open-meteo/weather-map-layer/commit/e0ce64221ff6e110ccdccc0c106155807f2051f4))
- initial release version is 0.0.1 ([8bb0824](https://github.com/open-meteo/weather-map-layer/commit/8bb08244f35053b9839269d439e71f16461aa57c))
- negative lon values ([b5381b9](https://github.com/open-meteo/weather-map-layer/commit/b5381b9f2d6580b575ead90d5f2214ca0897d5a4))
- release please config ([a6a0491](https://github.com/open-meteo/weather-map-layer/commit/a6a04913831d20267931456b5bc9e7b491bc0f34))
- release please manifest version ([28e4a72](https://github.com/open-meteo/weather-map-layer/commit/28e4a725b3461a79d4839234b5ae5eeac8291dd3))
- Wind values for ifs hres ([07ed3e5](https://github.com/open-meteo/weather-map-layer/commit/07ed3e5fd9ca8d5d58166619c461c3294e5861e8))
