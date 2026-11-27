# pond_ice_js

JavaScript port of the forest-pond ice forecast: the two lake models **FLake** and **Simstrat**
plus the complete input preparation of the original pipeline (`prep_inputs.py` + LakeEnsemblR).
Everything runs on the client, with no server and no dependencies, as plain ES modules that work in
the browser and in Node ≥ 18.

The pond's **location is not in the code** (nor in the tests, see Validation). `latitude` (and for
Open-Meteo `longitude`) are always passed in; the web page takes them from the user and keeps them in
a cookie or a share link. What `POND_DEFAULTS` holds is the pond's shape (40 m × 40 m wedge,
0.1–1.0 m deep) and the calibrated settings of the original pipeline (wind factor 0.1, sky view
0.93, extinction 2.0, sediment, start temperature).

## The web page

`index.html` is a static page for GitHub Pages (Settings → Pages → deploy from the branch, root
folder). Locally: `python3 -m http.server` in this folder and open http://localhost:8000/ (ES
modules do not load from `file://`).

The page is made for the people on the ice, not for modellers. It opens in **dark mode**
(Light/Dark button in the header, remembered in this browser) and shows only:

- three cards: **ice now**, **ice at the end of the forecast** (a range when the ensemble is on) and
  the **air temperature** now with the coldest and warmest hour ahead;
- the **chart** (Plotly, dark): ice of both models with end labels, measurements, air temperature,
  snow on the ground and on the ice; the forecast part is shaded. "2 weeks" and "Whole season"
  set the zoom; hover, zoom and PNG export work as usual. Times are in the browser's time zone. On
  phones the legend and toolbar are hidden and the end labels name the models.

Colours are samples of the **turbo** colormap (FLake blue, Simstrat orange, snow cyan, air lime on
dark, dark red on light), with separate steps for the dark and the light theme. They were checked for
colour-blind separation and contrast against the chart background; text stays in the text colour, and a
coloured dot next to it says which model a number belongs to.

With a stored location, the page **runs at once on load**: from October 24 of this ice season (or the
start date in the settings) up to now plus a **7-day forecast**. After that, **every change runs the
models again** by itself (shortly after the last keystroke; a run takes about 0.2 s in Chrome, 41 runs
with the ensemble about 1 s). All inputs sit in the **Settings** panel, which is closed by default and
opened from the header.

The weather is **downloaded once and reused**, so the page does not keep asking Open-Meteo: a
download is kept for 30 minutes (Open-Meteo updates its forecasts at most hourly), also across
reloads, in **sessionStorage**: only this tab, at most the last 3 downloads, deleted by the browser
when the tab is closed (a browser that restores the last session on start may restore it too), and
expired downloads are deleted when the page loads. A new tab downloads its own copy. It always reaches the longest forecast (16 days; the
ensemble 8 days), so changing the pond, the forecast days, the ensemble box or a later start date needs
no new download. Only another place, an earlier start date or a new day does. A page left open
fetches the newer forecast when it is looked at again after 30 minutes.

- **Location**: click the OpenStreetMap map (or drag the marker, type coordinates, or use the
  browser's position). Stored in the cookie `pondice` of this browser (400 days); measurements and
  the light/dark choice in localStorage. "Forget everything" removes the cookie, the measurements and
  the stored weather.
  The first visit (no cookie, no link) opens this panel with a short welcome.
- **Forecast**: start date, forecast days, the **ensemble** box (off by default) and the **Run**
  button, which runs at once (with the reused weather while it is fresh). Days older than 60 days
  come from the historical-forecast API. With the ensemble, the 40 members of the ICON ensemble are
  run as well and the chart shows their 10–90 % band, the normal forecast for 48 h and the ensemble
  median after that, as `plot_ice.py` did.
- **Load an Open-Meteo CSV**: runs on a file saved from the API (`format=csv`) instead; changes then
  run on the file, until Run or a new place switches back to the live forecast.
- **Pond settings**: shape, shelter, water and ground, inflow, model options (below). Problems
  are shown at once, and the page refuses to run outside the limits.
- **Measurements**: your own ice readings, drawn as markers; **Download results (CSV)** gives the
  hourly table (ice, snow, surface temperatures, ensemble percentiles).
- **Share** (header, and in the location box): copies a link with everything in the part after
  `#`, for example `…/#lat=50.12345&lon=10.12345&name=Forest+pond&maxDepth=1.5&inflowOn=1`.
  Browsers never send this part to the web server, so the location is in neither the repository nor
  the server logs. Opening a link stores it in the cookie, removes it from the address bar and runs
  at once, with the panel closed. Only settings that differ from the defaults are in the link.

Privacy: the page itself sends nothing anywhere except the coordinates to Open-Meteo (needed for
the weather) and map tile requests to OpenStreetMap (which show the map area being viewed).

`web/vendor/` holds the two libraries, so the page needs no CDN: Plotly 2.35.2 basic bundle (MIT)
and Leaflet 1.9.4 (BSD-2-Clause), each with its license file.

## Settings and their limits

The defaults are the original pipeline's pond. The limits are where the ported code was run
successfully against the original binaries and in a stress test of all corners (`src/config.js`):

| Setting | Default | Limits | Model input |
|---|---|---|---|
| Length × width | 40 × 40 m | 5–300 m each, area ≤ 50,000 m² | bathymetry, Simstrat seiche |
| Depth at the shallow end → maximum depth | 0.1 → 1.0 m | 0–5 m → 0.5–5 m, 0.1 m steps | wedge bathymetry, FLake mean depth, Simstrat grid (0.1 m layers) |
| Wind fetch | 40 m | 5–500 m | FLake |
| Visible sky (trees) | 93 % | 30–100 % | diffuse shortwave, canopy long-wave |
| Wind reaching the pond | 10 % | 2–100 % | wind scaling of both models |
| Water temperature at the start | 9.5 °C | 0–20 °C | uniform initial profile |
| Light extinction | 2.0 1/m | 0.3–10 1/m | both models |
| Ground temperature / layer depth | 6 °C / 2 m | 0–15 °C / 0.5–5 m | FLake sediment |
| Heat from the ground | 2.2 W/m² | 0–10 W/m² | Simstrat `hgeo` |
| Inflow, temperature | off; 1 L/s, 8 °C | 0–50 L/s, **at most what the shape allows**; 0–25 °C | both models (below) |
| Snow on the ice in FLake | off | | experimental, below |
| Fix Simstrat's snow on open water | on | | below |
| Simstrat to the end of the forecast | on | | end-time bug, below |

Why these limits: neither model can freeze a pond to the bottom (below about 0.5 m the ice of a
cold winter reaches the bottom; the page warns when the ice exceeds half the mean depth). Above
5 m and 50,000 m² the pond is a lake, with stratification and seiches this setup was never checked
for. Both models add an inflow once per hourly step, so an inflow must not replace too much water
per hour: at most half of any 0.1 m Simstrat layer in the inflow zone (the deep end of a sloping
pond holds little water) and 50 mm of water depth per hour for FLake. For the original pond this is
12.6 L/s; a 10 m × 10 m pond allows 1.1 L/s. At about twice the limit the water overshoots the
inflow temperature, and at four times the models blow up. Beyond 1 m depth and 40 m × 40 m,
Simstrat's water temperatures drift as much between two Fortran builds as between the port and the
binary (up to 5.7 °C at 5 m depth), so treat such results as one of several possible outcomes.

## Inflow

A stream or spring with constant flow `Q` and temperature `T`; the same amount leaves at the
surface, so the water level stays constant (`runPond` option `inflow: {Q [m³/s], T [°C]}`, each a
number or one value per meteo row).

- **FLake**: the inflow extension of FLake1D (`Qinflow`), reconstructed from the binary, because
  its source is not public: it adds the heat flux `ρc · (T_in − T_surface) · Q/A` to the water
  surface flux, after the sensible and latent heat and before the ice and snow get their share
  (under ice it goes into the ice). Matches FLake1D run on the same inflow file (table below).
- **Simstrat**: InflowMode 1 (manual placement), inflow and outflow spread over the top 1 m (or the
  whole pond if shallower), as LakeEnsemblR's surface inflow. Ported: `lateral_update` and the
  advection at constant water level. A changing water level is NOT ported and stops the run.
- Two LakeEnsemblR bugs are fixed in what the port writes for Simstrat: the time column is in days
  (LakeEnsemblR writes 1, 2, 3, …) and the temperature input is `Q·T` [°C m²/s] (LakeEnsemblR writes
  `T`). The original pipeline never had an inflow, so it never hit them.

## Snow on the ice in FLake (option, experimental)

FLake has a snow module, but FLake1D always passes snowfall = 0, so the original never had snow on
FLake's ice. The option feeds Open-Meteo's snowfall (water equivalent) to FLake as `dMsnowdt`.
Not validated (there is nothing to compare with). Last winter it raised FLake's peak ice from
23.65 to 24.39 cm (FLake snow up to 26 cm, Simstrat's 8.6 cm): the snow blocks the sunlight that
otherwise warms the water under the ice.

## Simstrat forcing modes

The `Forcing` switch of Simstrat says which weather columns it gets:

| Mode | Input | Long-wave from |
|---|---|---|
| 1 | wind, air temperature, solar radiation | computed, with a fixed humidity |
| 2 | mode 1 + vapour pressure | computed (clear sky) |
| 3 | mode 2 + cloud cover | computed with clouds |
| 4 | wind, total heat flux, solar radiation | (heat flux given) |
| **5** | **mode 2 + incoming long-wave** | **the input column** |

LakeEnsemblR chooses mode 5 when long-wave radiation is supplied, which `prep_inputs.py` does, so
the pond runs in mode 5. Modes 1–4 are not ported (warning).

## Layout

```
index.html              the web page (GitHub Pages serves it as is)
web/app.js              page logic: map, cookie / share link, settings form, runs, chart
web/state.js            what is stored (cookie, localStorage) and the share-link format
web/chart.js            the Plotly version of plot_ice.py
web/style.css, web/vendor/   styles; Plotly and Leaflet with their licenses
src/
  config.js             the user settings: defaults, limits, inflow limit, wedge bathymetry
  flake/flake.js        FLake (MIT): parameters, albedo/optics, SfcFlx, flake_driver, flake_interface
  flake/driver.js       FLake1D stand-alone driver, as the FLakeR binary runs it, incl. inflow (MIT)
  simstrat/simstrat.js  Simstrat 3.0.1 (GPL-3.0-or-later), all modules the pond uses, incl. inflow
  prep/openmeteo.js     Open-Meteo URL / fetch (JSON, forecast + historical) / CSV reader
  prep/ensemble.js      Open-Meteo ensemble: member weather (split_ensemble.py) and the 10-90 % band
  prep/forcing.js       port of prep_inputs.py (time shift, shortwave, longwave)
  prep/lakeensemblr.js  port of the LakeEnsemblR steps: model input files, incl. their rounding
  prep/numfmt.js        Python/R number formatting the original files went through
  pipeline.js           runPond(): Open-Meteo hourly data -> both models -> hourly series
  warn.js               console warnings for anything not ported
test/validate.mjs       validation against the original runs (test/reference/)
tools/                  how the reference data was made, Fortran debug build, input-file checker
```

## Use

```js
import { fetchOpenMeteo } from './src/prep/openmeteo.js';
import { runPond, iceTable } from './src/pipeline.js';

const loc = { latitude: 52.52, longitude: 13.41 };          // from the UI / cookie (example)
const om = await fetchOpenMeteo({ ...loc, startDate: '2026-10-24', endDate: '2026-12-02' });
const res = runPond(om.hourly, { latitude: loc.latitude, start: '2026-10-24 00:00', stop: '2026-12-02 23:00' });
// res.time[k] (UTC), res.flake.ice[k], res.simstrat.ice[k], res.simstrat.snow[k]  [m]
// res.flake.Ts/Tb/Tm, res.simstrat.T[j][k] at res.simstrat.depths[j]               [degC]
console.table(iceTable(res).slice(-24));                     // the original results table, in cm
```

`fetchOpenMeteoRange()` also covers periods older than about 3 months (historical-forecast API).
Both models together take about 0.1 s for a 97-day winter.

`runPond` options (all optional except `latitude`, `start`, `stop`): `tInit` (start water
temperature, default 9.5 °C), `skyView`, `windFactor`, `extinction`, `bathymetry`, `fetch`, `T_bs`,
`depth_bs`, `hgeo`, `inflow`, `flakeSnow`, `fixSimstratEndTime`, `fixSimstratSnow` (see below).
`toRunSettings()` in `src/config.js` turns the page's settings into these options and checks the
limits. Without options, the results are those of the original pipeline.

## Validation

```
echo <latitude> > test/reference/latitude.local     # once; the file is ignored by git
node test/validate.mjs
```

The reference runs were made at the pond's latitude, which sets the Coriolis parameter of both
models (and Simstrat's mixing amplifies even that). To keep the location private it is not in the
repository: the validation reads it from `test/reference/latitude.local` or `POND_LATITUDE`, and
the coordinates in the reference Open-Meteo files are blanked (the models do not use them).

There are two reference runs, made with the original pipeline (Python prep, LakeEnsemblR,
FLake1D and Simstrat 3.0.1 binaries) on the same Open-Meteo files:
*winter 2025-26* (2025-11-01 to 2026-02-05, 2328 h, start water 8.5 °C) and *week 2026-12-02*
(2026-10-24 to 2026-12-02, 960 h, 9.5 °C, the forecast of this week).

| Check (JS minus original) | winter 2025-26 | week 2026-12-02 |
|---|---|---|
| Model input files: every value of meteo.csv, FLake meteo + namelist, Simstrat forcing, par, grid, initial conditions, absorption | identical | identical |
| FLake ice thickness, max | 0.00006 cm | 0.00001 cm |
| FLake water temperatures (Ts, Tm, Tb), max | 0.00003 °C | 0.00002 °C |
| Simstrat ice thickness, max | 0.0067 cm | 0.0096 cm |
| Simstrat snow on ice, max | 0.0017 cm | 0.000005 cm |
| Simstrat water temperature, RMSE / max (11 depths) | 0.032 / 1.05 °C | 0.015 / 0.18 °C |
| *Same Simstrat source recompiled vs the binary*, RMSE / max | *0.021 / 0.71 °C* | *0.021 / 0.56 °C* |
| Results table (cm, 2 decimals) rows that differ | FLake 4 of 2327, Simstrat 126 of 2305, snow 0, all by 0.01 cm | FLake 0, Simstrat 138 of 937, snow 0, all by 0.01 cm |
| Peak ice FLake / Simstrat | 23.65 / 21.58 cm, same hour as original | 6.19 / 3.87 cm (original 3.88 cm, 1 h later) |

A third run checks the inflow, which the original never had: *week_inflow* is the week with a
synthetic, hourly varying inflow (2 ± 1 L/s, 8 ± 2 °C), run through both binaries directly
(`test/reference/week_inflow/README.md`). The JS inputs equal the files the binaries read. FLake:
ice within 0.00001 cm, temperatures within 0.00002 °C. Simstrat: ice within 0.063 cm, water RMSE
0.15 °C; the recompiled Fortran differs from the binary by 0.089 cm and 0.13 °C, and the first 24 h
match the full-precision Fortran to 6e-10. The inflow drives more mixing, so the builds drift
further apart than without it.

`test/browser_smoke.html` runs the week in a browser. `docs/overlay_winter_2025-26.png` and
`docs/overlay_week_2026-12-02.png` overlay the original results tables and the port's, with a
difference panel (made by `tools/js_ice_table.mjs` and `tools/overlay_original_vs_js.py`).

**FLake** reproduces the binary to the 6 digits it prints.

**Simstrat** was checked twice. Its k-epsilon mixing in a 1 m pond amplifies round-off by about
a factor of 10 per day during the autumn overturning. Two builds of the same Fortran code
(the shipped binary and the source recompiled with gfortran 13 and the same flags) drift apart
by up to 0.7 °C in water temperature, then come back together when the pond cools to freezing.
So no port can match the binary in water temperature to more than about this. It is the
same for the ice, which forms after the drift has died down: under 0.01 cm.
1. *Line by line*: `tools/simstrat_debug/` builds Simstrat 3.0.1 with a full-precision state
   dump. For the first 72 hours the JS state (temperatures, k, eps, U, fluxes, ice) matches it to
   1e-12 °C and 3e-10 relative, which is round-off level (the first differences are last-bit
   differences in the latent and sensible heat fluxes, from step 8 on).
2. *Against the binary*: the deviations are the size of the binary-vs-recompile deviations
   (table above).

The same holds between JavaScript engines. Chrome 158 and Node 22 differ in the last bit of a
few `Math` results. FLake still agrees to 1e-16 m, and Simstrat ice to 0.007 cm
(`test/browser_smoke.html` runs the week in a browser).

## Faithful to the original, including its quirks

The port reproduces what the original pipeline actually computed, not what the papers describe.
These were identified against the binaries and are kept on purpose:

- **FLake1D binary** (FLakeR's `nixflake`): `C_T_max = e − 2 = 0.718282` (published FLake: 0.8),
  `c_relax_h = 0.010` (published: 0.030), Earth rotation 7.29e-5 1/s, fixed air pressure 1e5 Pa
  (FLake gets no pressure input). The long-wave input column is not used: FLake computes
  atmospheric long-wave from cloud cover, counting all cloud as low cloud. No snowfall reaches
  FLake (`dMsnowdt = 0`), so FLake never has snow on its ice (the `flakeSnow` option changes
  this). `output.dat`'s `Ts` is the mixed-layer temperature.
- **Simstrat 3.0.1**:
  - LakeEnsemblR writes `init_cond.dat` with 6 columns (no salinity), but Simstrat reads 7 values
    per line, so the file is misread (salinity 3e-6, k 5e-10, eps taken from the next line's depth,
    only 2 rows used). `readInitialConditions()` repeats this.
  - The light absorption at the lowest face is 0.
  - The run stops at 00:00 of the last day, so the last 23 hours have no Simstrat values (end-time
    bug). `fixSimstratEndTime: true` runs to `stop`; the hours before are unchanged. The page turns
    this fix on by default.
  - When the ice melts from above while the air is between 0 and 1 °C, the snow on it is left on
    the open water (only melting from below removes it). Simstrat then computes the surface heat
    loss as if the water were 0 °C snow, and the water warms without limit (found in the stress
    test: 23 °C in December in a 5 m pond). `fixSimstratSnow: true` removes the snow as Simstrat
    does when the ice melts from below; the page turns this on by default. It did not happen in
    the reference runs, so their results are the same either way. Without the fix, a warning says
    when it happens.
  - The deepest output depth can be NaN for some depths (Simstrat builds the output depths by
    subtracting 0.1 repeatedly, and the sum can end just below the bottom). The 1 m pond is not
    affected.
  - `k_min` in the par file is ignored by 3.0.1.
- **LakeEnsemblR**:
  - Values are rounded to 8 significant digits, and wind is scaled after rounding and then rounded
    again.
  - Simstrat gets every meteo row, while FLake gets `start ≤ t < stop`.
  - `p_air` is the rounded mean pressure, and `a_seiche` comes from the surface area.
  - FLake's depth is the frustum-volume mean depth (0.5479 m).
  - Ice is stored as a netCDF float before the table is rounded.
- **prep_inputs.py**: radiation and precipitation are shifted back 1 h. Shortwave is
  0.93 × diffuse, with no direct beam. Long-wave is Brutsaert + Crawford-Duchon mixed with canopy
  emission. Formatting is to 1–2 decimals, rounded half to even like Python.

## Not ported

These parts are not used by the pond setup, so they were skipped. Each one is marked by a
`NOT PORTED` banner in the code. Reaching one at run time prints a console warning
(`[pond-ice] NOT PORTED: …`) and lands in `warnings` (src/warn.js):

- FLake1D's constant inflow modes (`QS`, `DTinflow`, `DTfixed`); the inflow from a file is ported
- Simstrat: a changing water level (inflow ≠ outflow), InflowMode 2 (density-driven inflow), AED2,
  forcing modes 1–4, filtered wind, pressure gradients, Mellor-Yamada, non-equidistant grids,
  snapshots, output at listed depths/times or bottom-referenced
- LakeEnsemblR: meteo time steps other than 1 h, `init_depth` below the max depth, the initial
  mixed-layer depth of a non-uniform start profile (`calc_hmix`; the pond starts uniform)
- the other LakeEnsemblR models (GLM, GOTM, MyLake), calibration, ensemble netCDF output

## Licenses

- `src/simstrat/` and everything not listed below: **GPL-3.0-or-later** (Simstrat is GPL-3.0-or-later,
  © Eawag). See `LICENSE`.
- `src/flake/`: **MIT**, like FLake (© D. Mironov, DWD, and the FLake contributors; distributed by
  IGB Berlin). The Fortran was read from the FLake copy in NCAR/ccpp-physics, whose repository
  license is Apache-2.0, so both texts are in `LICENSES/`.

- `web/vendor/`: Plotly (MIT) and Leaflet (BSD-2-Clause), license files next to them.
- Weather data: Open-Meteo, CC BY 4.0 (credited on the page). Its free API is for
  non-commercial use. Map tiles: © OpenStreetMap contributors.

All of the code licenses allow free use, commercial or not. GPL only adds conditions when the code is
redistributed: the source must stay available under the GPL, which a public GitHub Pages repo
already does.
