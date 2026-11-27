// SPDX-License-Identifier: GPL-3.0-or-later
//
// The user-adjustable settings: one list with defaults (= the original pipeline's configuration)
// and the limits the ported model code is meant for. The web page builds its form from it, and
// toRunSettings() checks a settings object and turns it into the options of runPond().
//
// Why these limits: the port covers the shallow, small, closed pond the original was set up for
// (FLake: a lake without deep stratification; Simstrat: a 0.1 m grid, so 5 m depth = 50 cells; the
// seiche and wind settings of LakeEnsemblR are for small lakes). Validated are 1 m depth and a
// 40 m x 40 m pond (README); other values inside the limits use the same code paths.

import { pyFixed } from './prep/numfmt.js';

export const SETTINGS = [
  // group, key, label, unit, default, min, max, step, help
  { group: 'Pond shape', key: 'length', label: 'Length', unit: 'm', def: 40, min: 5, max: 300, step: 1,
    help: 'Pond surface length' },
  { group: 'Pond shape', key: 'width', label: 'Width', unit: 'm', def: 40, min: 5, max: 300, step: 1,
    help: 'Pond surface width (surface area at most 50,000 m²)' },
  { group: 'Pond shape', key: 'shallowDepth', label: 'Depth at the shallow end', unit: 'm', def: 0.1, min: 0, max: 5, step: 0.1,
    help: 'The bottom slopes linearly from this depth to the maximum depth (wedge shape)' },
  { group: 'Pond shape', key: 'maxDepth', label: 'Maximum depth', unit: 'm', def: 1.0, min: 0.5, max: 5, step: 0.1,
    help: 'Deepest point, in steps of 0.1 m (Simstrat uses 0.1 m layers). Neither model can freeze a pond to the bottom' },
  { group: 'Pond shape', key: 'fetch', label: 'Wind fetch', unit: 'm', def: 40, min: 5, max: 500, step: 1,
    help: 'Open water distance the wind blows over (FLake)' },
  { group: 'Trees and shelter', key: 'skyView', label: 'Visible sky', unit: '%', def: 93, min: 30, max: 100, step: 1, div: 100,
    help: 'Share of the sky not hidden by trees: scales the diffuse sunlight; the hidden part radiates like the canopy' },
  { group: 'Trees and shelter', key: 'windFactor', label: 'Wind reaching the pond', unit: '%', def: 10, min: 2, max: 100, step: 1, div: 100,
    help: 'Wind at the pond as a share of the open-field wind (calibrated: 10 %)' },
  { group: 'Water and ground', key: 'tInit', label: 'Water temperature at the start', unit: '°C', def: 9.5, min: 0, max: 20, step: 0.1,
    help: 'Uniform water temperature on the start date' },
  { group: 'Water and ground', key: 'extinction', label: 'Light extinction', unit: '1/m', def: 2.0, min: 0.3, max: 10, step: 0.1,
    help: 'How fast light fades with depth (2 = brown forest water, 0.5 = clear water)' },
  { group: 'Water and ground', key: 'T_bs', label: 'Ground temperature deep down', unit: '°C', def: 6.0, min: 0, max: 15, step: 0.1,
    help: 'FLake: sediment temperature at the depth below' },
  { group: 'Water and ground', key: 'depth_bs', label: 'Depth of that ground layer', unit: 'm', def: 2.0, min: 0.5, max: 5, step: 0.1,
    help: 'FLake: thickness of the thermally active sediment' },
  { group: 'Water and ground', key: 'hgeo', label: 'Heat from the ground', unit: 'W/m²', def: 2.2, min: 0, max: 10, step: 0.1,
    help: 'Simstrat: constant heat flux from the bottom' },
  { group: 'Inflow', key: 'inflowOn', label: 'Pond has an inflow', type: 'bool', def: false,
    help: 'A stream or spring; the same amount leaves at the surface, so the water level stays constant' },
  { group: 'Inflow', key: 'inflowQ', label: 'Inflow', unit: 'L/s', def: 1.0, min: 0, max: 50, step: 0.1, div: 1000,
    help: 'Constant inflow. The largest value depends on the pond shape (shown when it is exceeded)' },
  { group: 'Inflow', key: 'inflowT', label: 'Inflow temperature', unit: '°C', def: 8.0, min: 0, max: 25, step: 0.1,
    help: 'Constant temperature of the inflowing water (springs: about the yearly mean air temperature)' },
  { group: 'Models', key: 'flakeSnow', label: 'Snow on the ice in FLake (experimental)', type: 'bool', def: false,
    help: 'Feeds Open-Meteo snowfall into FLake\'s snow module. The original never did this, so it is not validated' },
  { group: 'Models', key: 'fixSimstratSnow', label: 'Fix Simstrat\'s snow on open water', type: 'bool', def: true,
    help: 'Simstrat 3.0.1 can leave snow on the water after the ice melts, and the water then warms without limit. The original runs had this bug' },
  { group: 'Models', key: 'fixSimstratEndTime', label: 'Simstrat to the end of the forecast', type: 'bool', def: true,
    help: 'Simstrat 3.0.1 stops at 00:00 of the last day; this runs it to the end (earlier hours unchanged)' },
];

export const MAX_AREA = 50000;
export const DEFAULTS = Object.fromEntries(SETTINGS.map((s) => [s.key, s.def]));

/** Bathymetry of a wedge-shaped pond, as prep_inputs.py builds it (0.1 m steps, 1 decimal, at least 5 m²). */
export function wedgeBathymetry(length, width, shallowDepth, maxDepth) {
  const area = length * width;
  const n = Math.round(maxDepth / 0.1);
  const rows = [];
  for (let i = 0; i <= n; i++) {
    const z = i / 10;
    const a = z <= shallowDepth ? area : area * (maxDepth - z) / (maxDepth - shallowDepth);
    rows.push({ depth: pyFixed(z, 1), area: pyFixed(Math.max(a, 5), 1) });
  }
  return rows;
}

/**
 * Largest inflow [L/s] the models handle for this pond shape. Both models add the inflow explicitly
 * once per hourly time step, so it must not replace too much water per step:
 *  - Simstrat spreads the inflow (and the equal outflow) evenly over the top 1 m, layer by layer, no
 *    matter how small a layer is; the deepest layers of a sloping pond hold little water. Limit: at
 *    most half of any of those 0.1 m layers is exchanged per hour.
 *  - FLake mixes the inflow into its mixed layer; limit: 50 mm of water depth per hour.
 * Found by running the corners of the setting limits: beyond about twice these values the water
 * temperature overshoots the inflow temperature, and the models blow up at about four times.
 */
export function maxInflow(s) {
  const bathy = wedgeBathymetry(s.length, s.width, s.shallowDepth, Math.round(s.maxDepth * 10) / 10);
  const zone = Math.min(1.0, s.maxDepth), nZone = Math.round(zone * 10);
  let vMin = Infinity;
  for (let i = 0; i < Math.min(nZone, bathy.length - 1); i++) vMin = Math.min(vMin, 0.1 * (bathy[i].area + bathy[i + 1].area) / 2);
  const qSimstrat = 0.5 * vMin * zone / 0.1 / 3600;              // m3/s
  const qFLake = 0.050 / 3600 * s.length * s.width;             // m3/s
  return Math.floor(Math.min(qSimstrat, qFLake) * 1000 * 10) / 10;
}

/** Check settings against the limits. Returns a list of problems (empty = fine). */
export function checkSettings(s) {
  const err = [];
  for (const d of SETTINGS) {
    const v = s[d.key];
    if (d.type === 'bool') { if (typeof v !== 'boolean') err.push(`${d.label}: must be on or off`); continue; }
    if (!Number.isFinite(v)) { err.push(`${d.label}: not a number`); continue; }
    if (v < d.min || v > d.max) err.push(`${d.label}: ${v} ${d.unit} is outside ${d.min} to ${d.max} ${d.unit}`);
  }
  if (s.length * s.width > MAX_AREA) err.push(`Surface area ${s.length * s.width} m² is above ${MAX_AREA} m²`);
  if (Math.abs(Math.round(s.maxDepth * 10) - s.maxDepth * 10) > 1e-9) err.push('Maximum depth: use steps of 0.1 m');
  if (s.shallowDepth >= s.maxDepth) err.push('Depth at the shallow end must be less than the maximum depth');
  if (s.inflowOn && !err.length && s.inflowQ > maxInflow(s)) err.push(`Inflow: ${s.inflowQ} L/s is too much for this pond, at most ${maxInflow(s)} L/s (the models exchange the water once per hour)`);
  return err;
}

/** Settings (form units) -> the pond part of the runPond() options. */
export function toRunSettings(s) {
  const err = checkSettings(s);
  if (err.length) throw new Error(err.join('; '));
  const sc = (k) => s[k] / (SETTINGS.find((d) => d.key === k).div ?? 1);   // 93 / 100 is exactly 0.93
  return {
    bathymetry: wedgeBathymetry(s.length, s.width, s.shallowDepth, Math.round(s.maxDepth * 10) / 10),
    fetch: s.fetch, skyView: sc('skyView'), windFactor: sc('windFactor'), tInit: s.tInit, extinction: s.extinction,
    T_bs: s.T_bs, depth_bs: s.depth_bs, hgeo: s.hgeo,
    inflow: s.inflowOn ? { Q: sc('inflowQ'), T: s.inflowT } : null,
    flakeSnow: s.flakeSnow, fixSimstratEndTime: s.fixSimstratEndTime, fixSimstratSnow: s.fixSimstratSnow,
  };
}
