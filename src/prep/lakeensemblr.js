// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of the LakeEnsemblR steps the original pipeline used (export_config + run_ensemble with
// models FLake and Simstrat, LakeEnsemblR 1.x as installed with the original setup): the meteo
// table and the pond description are turned into the FLake and Simstrat inputs, including the
// rounding of every value written to the model input files. Only the code path of the pond is
// ported; anything else warns (see ../warn.js).

import { notPorted } from '../warn.js';
import { readInitialConditions } from '../simstrat/simstrat.js';
import { signif, r15, roundHalfEven, rMean } from './numfmt.js';

/**
 * Pond description and calibrated settings of the original pipeline (prep_inputs.py,
 * run_models.R, LakeEnsemblR.yaml). This is the pond's shape and the tuned model settings,
 * NOT its location: latitude (and longitude for Open-Meteo) always come from the user.
 */
export const POND_DEFAULTS = Object.freeze({
  // Wedge-shaped pond: 40 m x 40 m, bottom slopes linearly from 0.1 m to 1.0 m depth
  // (prep_inputs.py: max(1600 if z <= 0.1 else 1600 (1 - z) / 0.9, 5), written with 1 decimal).
  bathymetry: Object.freeze([
    [0.0, 1600.0], [0.1, 1600.0], [0.2, 1422.2], [0.3, 1244.4], [0.4, 1066.7], [0.5, 888.9],
    [0.6, 711.1], [0.7, 533.3], [0.8, 355.6], [0.9, 177.8], [1.0, 5.0],
  ].map(([depth, area]) => Object.freeze({ depth, area }))),
  extinction: 2.0,     // light extinction [1/m], brown forest water (yaml light.Kw all: 2.0)
  fetch: 40.0,         // wind fetch [m] (FLake fetch_lk)
  windFactor: 0.1,     // wind scaling, calibrated (yaml scaling_factors all + Simstrat: wind_speed)
  tInit: 9.5,          // uniform start water temperature [degC] (run.sh T_INIT)
  T_bs: 6.0,           // FLake: sediment temperature [degC] at depth_bs below the bottom (run_models.R)
  depth_bs: 2.0,       // FLake: depth of the thermally active sediment layer [m]
  hgeo: 2.2,           // Simstrat: constant bottom heat flux [W/m2], stand-in for mud heat
  outDepthStep: 0.1,   // output depth spacing [m] (yaml output.depths), also sets Simstrat's grid
});

const HOUR_MS = 3600e3, DAY_MS = 86400e3;
const parseUtc = (s) => {
  const t = Date.parse(s.replace(' ', 'T') + (s.length <= 16 ? ':00' : '') + 'Z');
  if (!Number.isFinite(t)) throw new Error(`bad date/time: ${s}`);
  return t;
};

// R seq(from, to, by) for doubles: from + (0:n) * by, n = floor((to - from) / by + 1e-10), and
// like R clipped at `to` (0.6 / 0.1 overshoots to 0.6000000000000001 otherwise)
function rSeq(from, to, by) {
  const n = Math.floor((to - from) / by + 1e-10);
  return Array.from({ length: n + 1 }, (_, i) => Math.min(from + i * by, to));
}
// R approx(x, y, xout) (linear, rule = 1)
function approx(x, y, xo) {
  return xo.map((v) => {
    if (v < x[0] || v > x[x.length - 1]) return NaN;
    let i = 0;
    while (i < x.length - 2 && v > x[i + 1]) i++;
    if (v === x[i + 1]) return y[i + 1];
    return y[i] + (y[i + 1] - y[i]) * ((v - x[i]) / (x[i + 1] - x[i]));
  });
}

/** FLake mean depth as export_location() computes it (frustum volumes on a 0.1 m grid / surface area). */
export function lerMeanDepth(bathy) {
  const d = bathy.map((b) => b.depth), a = bathy.map((b) => b.area);
  const ld = rSeq(Math.min(...d), Math.max(...d), 0.1);
  const la = approx(d, a, ld);
  let vol = 0;
  for (let i = 1; i < ld.length; i++) {
    const h = ld[i] - ld[i - 1];
    vol += (h / 3) * (la[i] + la[i - 1] + Math.sqrt(la[i] * la[i - 1]));
  }
  return signif(vol / la[0], 4);
}

/**
 * Build the FLake and Simstrat inputs of one run.
 * @param {object} meteo  output of prepareMeteo() (the meteo.csv columns)
 * @param {object} run    {start, stop: 'YYYY-MM-DD HH:MM[:SS]' UTC, latitude, plus any POND_DEFAULTS
 *                        override, initProfile: optional [{depth, T}] instead of tInit}
 * @returns {{flake: {cfg, met, datetime}, simstrat: object, info: object}}
 */
export function buildModelInputs(meteo, run) {
  const p = { ...POND_DEFAULTS, ...run };
  if (!Number.isFinite(p.latitude)) throw new Error('latitude missing: the pond location must be supplied by the user');
  const t0 = parseUtc(p.start), t1 = parseUtc(p.stop);
  const tm = meteo.datetime.map(parseUtc);
  const dtMet = tm[1] - tm[0];
  if (dtMet !== HOUR_MS) notPorted('meteo time step other than 1 hour (LakeEnsemblR get_meteo_time_step / out_hour)');
  if (tm[0] > t0 || tm[tm.length - 1] < t1) throw new Error(`meteo data ${meteo.datetime[0]} .. ${meteo.datetime[tm.length - 1]} do not cover the run ${p.start} .. ${p.stop}`);
  const bathy = p.bathymetry;
  const maxDepth = Math.max(...bathy.map((b) => b.depth));
  if (p.initDepth !== undefined && p.initDepth !== maxDepth) notPorted('LakeEnsemblR init_depth below max_depth (hypsograph shift)');
  const profile = p.initProfile ?? [0.0, 0.25, 0.5, 0.75, 1.0].map((z) => ({ depth: z * maxDepth, T: p.tInit }));

  // ---- format_met(): derived variables, rounding, scale_met() ----
  const f = p.windFactor;
  const vap = meteo.relh.map((rh, i) => rh / 100 * 6.11 * Math.exp(17.27 * meteo.airT[i] / (237.3 + meteo.airT[i])));

  // FLake: rows start <= t < stop; columns I_atm, T_a, e_a, U_a, cloud (signif 8, scaled, signif 8)
  const fl = { I_atm: [], T_a: [], e_a: [], U_a: [], cloud: [] }, flTime = [], flRows = [];
  tm.forEach((t, i) => {
    if (!(t >= t0 && t < t1)) return;
    flRows.push(i);
    fl.I_atm.push(signif(signif(meteo.swr[i], 8) * 1.0, 8));
    fl.T_a.push(signif(meteo.airT[i], 8));
    fl.e_a.push(signif(vap[i], 8));
    fl.U_a.push(signif(signif(meteo.wind[i], 8) * f, 8));
    fl.cloud.push(signif(meteo.cloud[i], 8));
    flTime.push(meteo.datetime[i]);
  });

  // Simstrat: every meteo row (LakeEnsemblR does not cut Simstrat's file to the run period);
  // forcing mode 5 + precipitation [m/h] (snow model on)
  const year = new Date(t0).getUTCFullYear();
  const y0 = Date.UTC(year, 0, 1);
  const days = (t) => r15((t - y0) / DAY_MS);
  const cols = [[], [], [], [], [], [], []];
  tm.forEach((t, i) => {
    cols[0].push(signif(signif(meteo.wind[i], 8) * f, 8));             // u10
    cols[1].push(0);                                                    // v10 (no wind direction)
    cols[2].push(signif(meteo.airT[i], 8));
    cols[3].push(signif(signif(meteo.swr[i], 8) * 1.0, 8));
    cols[4].push(signif(vap[i], 8));                                    // vapour pressure [hPa]
    cols[5].push(signif(signif(meteo.lwr[i], 8) * 1.0, 8));
    cols[6].push(signif(meteo.precip[i] / 24 / 1000, 8));               // total precipitation [m/h]
  });

  // ---- FLake namelist (export_location, export_init_cond, run_models.R) ----
  const depthW = lerMeanDepth(bathy);
  const sorted = [...profile].sort((a, b) => a.depth - b.depth);
  const uniform = sorted.every((r) => r.T === sorted[0].T);
  if (!uniform) notPorted('FLake initial mixed-layer depth from a non-uniform profile (rLakeAnalyzer calc_hmix); using h_ML = depth');
  const flake = {
    cfg: {
      del_time: dtMet / 1000, T_wML_in: sorted[0].T, T_bot_in: sorted[sorted.length - 1].T, h_ML_in: depthW,
      depth_w: depthW, fetch: p.fetch, depth_bs: p.depth_bs, T_bs: p.T_bs, latitude: p.latitude, c_relax_C: 0.0030,
      z_wind: 10.0, z_Taqa: 2.0, optic: { nband: 1, frac: [1], extincoef: [p.extinction] },
    },
    met: fl,
    datetime: flTime,
    rows: flRows,
  };

  // ---- Simstrat (.par, hypsograph, init_cond.dat, light_absorption.dat) ----
  // init_cond.dat as LakeEnsemblR writes it: 6 columns, no salinity column. Simstrat reads 7 values
  // per line (list-directed READ), so the file is misread; readInitialConditions() repeats that.
  const icText = ['Depth [m]\tU [m/s]\tV [m/s]\tT [deg C]\tk [J/kg]\teps [W/kg]',
    ...sorted.map((r) => `${-r.depth}\t0\t0\t${r.T}\t3e-06\t5e-10`)].join('\n') + '\n';
  const surfArea = Math.max(...bathy.map((b) => b.area)) / 1e6;
  const startDay = days(t0), endDay = days(t1);
  const meanP = rMean(meteo.p);
  const simstrat = {
    config: { Forcing: 5, IceModel: 1, SnowModel: 1, TurbulenceModel: 1, StabilityFunction: 2, FluxCondition: 1,
      UserDefinedWaterAlbedo: false, UseFilteredWind: false, SeicheNormalization: 2, WindDragModel: 3, InflowMode: 0,
      PressureGradients: 0, CoupleAED2: false, SplitSeicheParameter: false },
    params: {
      lat: p.latitude, p_air: roundHalfEven(meanP / 100),
      a_seiche: r15(10 ** (-2.8591 + 0.7029 * Math.log10(surfArea))),
      a_seiche_w: 0, strat_sumr: 0, q_nn: 1.0, f_wind: 1.0, c10: 1, cd: 0.002, hgeo: p.hgeo, p_sw_water: 1.0,
      p_lw: 1.0, p_windf: 1, beta_sol: 0.3, wat_albedo: 0.08, p_sw_ice: 1.0, freez_temp: 0.00, snow_temp: 1,
    },
    grid: roundHalfEven(maxDepth / p.outDepthStep),
    morphology: bathy.map((b) => ({ depth: b.depth, area: b.area })),
    initialConditions: readInitialConditions(icText),
    forcing: { t: tm.map(days), cols },
    // export_extinction(): one depth, written as the fixed line "-1 -1.00"
    absorption: { t: [startDay, endDay], z: [-1.0], values: [[p.extinction], [p.extinction]] },
    simulation: { timestep: dtMet / 1000, startYear: year, startDay, endDay },
    output: { depthInterval: p.outDepthStep, every: 1 },
  };
  // ---- Options the original pipeline never used (validated separately, see README) ----
  // Inflow: run.inflow = {Q [m3/s], T [degC]}, each a number or one value per meteo row. Written the
  // way LakeEnsemblR's export_flow() would, with two of its bugs fixed (README): Simstrat gets times
  // in days (LakeEnsemblR writes 1, 2, 3, ...) and the temperature input as Q * T (LakeEnsemblR
  // writes T, Simstrat expects degC m2/s). The surface outflow equals the inflow (overflowing pond,
  // constant water level). The inflow enters spread over the top 1 m (LakeEnsemblR's "-1.00 0.00"),
  // or over the whole depth if the pond is shallower.
  if (p.inflow) {
    const at = (v, i) => (typeof v === 'number' ? v : v[i]);
    const Q = tm.map((_, i) => at(p.inflow.Q, i)), T = tm.map((_, i) => at(p.inflow.T, i));
    if (Q.some((q) => !(q >= 0)) || T.some((x) => !Number.isFinite(x))) throw new Error('inflow: Q must be >= 0 and T a number');
    const A = Math.max(...bathy.map((b) => b.area));
    flake.cfg.inflow = { qs: flRows.map((i) => signif(Q[i] / A, 8)), T: flRows.map((i) => signif(T[i], 8)) };
    const zTop = -Math.min(1.0, maxDepth);
    const q8 = Q.map((q) => signif(q, 8));
    const file = (vals) => ({ nval_deep: 0, nval_surface: 2, z: [zTop, 0.0], t: simstrat.forcing.t, values: vals.map((v) => [v, v]) });
    simstrat.config.InflowMode = 1;
    simstrat.lateral = {
      Qin: file(q8), Qout: file(q8.map((q) => -q)),
      Tin: file(q8.map((q, i) => signif(q * T[i], 8))), Sin: file(q8.map(() => 0)),
    };
  }
  // Snow into FLake: Open-Meteo snowfall (water equivalent, the meteo.csv column) as FLake's snow
  // accumulation rate dMsnowdt [kg m-2 s-1]. FLake1D always passes 0.
  if (p.flakeSnow) flake.cfg.snowfall = flRows.map((i) => meteo.snow[i] / 86400);

  return { flake, simstrat, info: { year, startDay, endDay, depthW, initCondText: icText, p_air: simstrat.params.p_air } };
}
