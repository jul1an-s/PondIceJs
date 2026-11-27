// SPDX-License-Identifier: GPL-3.0-or-later
//
// Simstrat 3.0.1 (Eawag), a 1D k-epsilon lake model with ice and snow, ported to JavaScript.
// Port of https://github.com/Eawag-AppliedSystemAnalysis/Simstrat, tag v3.0.1 (2021-04-23),
// the version shipped as simstrat_linux_301 in SimstratR / LakeEnsemblR.
// Copyright (C) 2020 Eawag - Swiss Federal Institute of Aquatic Science and Technology.
// This port is free software under the GNU General Public License v3 or later, like Simstrat.
//
// Layout: one section per Fortran module (strat_grid, strat_forcing, strat_absorption,
// strat_stability, strat_windshear/temp/transport, strat_discretization, strat_solver,
// strat_turbulence, strat_keps, strat_ice). Arrays keep the Fortran 1-based indices
// (index 0 unused unless Fortran has it), so each line can be checked against the original.
//
// ====================================================================================
//  NOT PORTED (the pond configuration does not use them). Reaching one of these prints
//  a console warning (see ../warn.js) and the results are NOT validated:
//   - density-driven inflow (InflowMode 2); in- and outflows that change the lake level
//     (InflowMode 1 is ported for a constant level, e.g. surface outflow = inflow)
//   - AED2 biogeochemistry coupling (CoupleAED2)
//   - forcing modes 1 and 4, filtered wind (UseFilteredWind)
//   - pressure gradients (PressureGradients 1, 2), Mellor-Yamada (TurbulenceModel 2)
//   - non-equidistant grids (Grid as list or file), snapshots
//   - output at listed depths/times, OutputDepthReference "bottom" (only a depth interval
//     below the surface, written every n steps, like the pond setup)
//  Everything on the path the pond uses (k-eps, quasi-equilibrium stability, no-flux
//  boundaries, forcing mode 5, Wüest-Lorke wind drag, seiche energy, Grishchenko albedo,
//  ice + snow, geothermal heat flux) is ported 1:1.
// ====================================================================================

import { notPorted, warnOnce } from '../warn.js';

// ---------------------------------------------------------------------------------------------
// MODULE strat_consts
// ---------------------------------------------------------------------------------------------
export const C = Object.freeze({
  pi: 4.0 * Math.atan(1.0), rho_air: 1.2, g: 9.81, kappa: 0.41, K_s: 0.05, z0: 0.5,
  rho_0: 1000.0, cp: 4182, cp_air: 1005, Prndtl: 0.8, k_min: 1.0e-12, eps_min: 1.0e-30,
  avh_min: 1.0e-8, k_ice: 2.22, k_snow: 0.2, l_h: 3.34e+5, l_e: 0, ice_dens: 916.2,
  snowice_dens: 875, rho_s_0: 250, rho_s_max: 450, cp_s: 2090, emiss_water: 0.97, emiss_ice: 0.98,
  C01: 5.8 / 3600, C02: 21.0 / 1000, Ha_a: 0.68, Ha_b: 0.036, Ha_c: 0.18, Hk_CH: 1.5e-3, Hv_CE: 1.5e-3,
  lambda_snow: 24, lambda_snowice: 3, lambda_ice: 1, ice_albedo: 0.25, snowice_albedo: 0.35,
  snow_albedo: 0.7, ce1: 1.44, ce2: 1.92, ce3: -0.4, sig_k: 1.0, cmue: 0.09, r_a: 0.03, B0: 0.61,
  sig: 5.67e-8, a1: 0.92, a2: 0.74, b1: 16.6, b2: 10.1, c1: 0.08, e1: 1.8, e2: 1.33, sl: 0.2,
});
const SECONDS_PER_DAY = 86400;

// Default parameters of a Simstrat .par file (the values LakeEnsemblR's template uses)
export const DEFAULTS = Object.freeze({
  config: {
    TurbulenceModel: 1, StabilityFunction: 2, FluxCondition: 1, Forcing: 5,
    UserDefinedWaterAlbedo: false, UseFilteredWind: false, SeicheNormalization: 2, WindDragModel: 3,
    InflowMode: 0, PressureGradients: 0, IceModel: 1, SnowModel: 1, CoupleAED2: false,
    SplitSeicheParameter: false,
  },
  params: {
    lat: 47.55, p_air: 990, a_seiche: 0.001, a_seiche_w: 0, strat_sumr: 0, q_nn: 1.0, f_wind: 1.0,
    c10: 1, cd: 0.002, hgeo: 0.1, p_sw_water: 1.0, p_lw: 1.0, p_windf: 1, beta_sol: 0.3, wat_albedo: 0.08,
    p_sw_ice: 1.0, freez_temp: 0.00, snow_temp: 1,
  },
});

// ---------------------------------------------------------------------------------------------
// utilities.f90
// ---------------------------------------------------------------------------------------------
// SUBROUTINE Interp on 1-based arrays: z(1..num_z), y(1..num_z) -> yi(1..num_zi) at zi(1..num_zi).
// zi/yi may be offset views: pass `zoff`, `yoff` so that zi(k) = zarr[zoff + k].
function interp(z, y, num_z, zi, yi, num_zi, zioff = 0, yioff = 0) {
  if (num_z === 1) { for (let k = 1; k <= num_zi; k++) yi[yioff + k] = y[1]; return; }
  let posk1 = 1;
  while (posk1 <= num_zi && zi[zioff + posk1] <= z[1]) { yi[yioff + posk1] = y[1]; posk1++; }
  let posk2 = num_zi;
  while (posk2 >= 1 && zi[zioff + posk2] >= z[num_z]) { yi[yioff + posk2] = y[num_z]; posk2--; }
  let posi = 1;
  for (let i = posk1; i <= posk2; i++) {
    while (zi[zioff + i] > z[posi + 1]) posi++;
    yi[yioff + i] = y[posi] + (zi[zioff + i] - z[posi]) * (y[posi + 1] - y[posi]) / (z[posi + 1] - z[posi]);
  }
}
// SUBROUTINE Interp_nan (output interpolation): NaN outside the range
function interpNan(z, y, num_z, zi, num_zi) {
  const yi = new Float64Array(num_zi + 1);
  let posk1 = 1;
  while (posk1 <= num_zi && zi[posk1] < z[1]) { yi[posk1] = NaN; posk1++; }
  let posk2 = num_zi;
  while (posk2 >= 1 && zi[posk2] > z[num_z]) { yi[posk2] = NaN; posk2--; }
  let posi = 1;
  for (let i = posk1; i <= posk2; i++) {
    while (zi[i] > z[posi + 1]) posi++;
    yi[i] = y[posi] + (zi[i] - z[posi]) * (y[posi + 1] - y[posi]) / (z[posi + 1] - z[posi]);
  }
  return yi;
}
function calcDensity(T, S) {
  const rho0t = 0.9998395 + T * (6.7914e-5 + T * (-9.0894e-6 + T * (1.0171e-7 + T * (-1.2846e-9 + T * (1.1592e-11 + T * (-5.0125e-14))))));
  const rho0st = (8.181e-4 + T * (-3.85e-6 + T * (4.96e-8))) * S;
  return C.rho_0 * (rho0t + rho0st);
}
const isLeapYear = (y) => (y % 4 === 0) && (!(y % 100 === 0) || y % 400 === 0);
const daysPerMonth = (y) => [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function initCalendar(start_year, datum) {
  let current_year = start_year, elapsed_days = 0;
  for (;;) {
    const dpy = isLeapYear(current_year) ? 366 : 365;
    if ((elapsed_days + dpy) < datum) { elapsed_days += dpy; current_year++; } else break;
  }
  let days_left = datum - elapsed_days;
  const dpm = daysPerMonth(current_year);
  for (let i = 0; i < 12; i++) {
    if (days_left > dpm[i]) days_left -= dpm[i];
    else return { current_year, current_month: i + 1, current_day: days_left };
  }
  return { current_year, current_month: 12, current_day: days_left };
}
function updateCalendar(cal, dt) {
  const dpm = daysPerMonth(cal.current_year);
  const new_day = cal.current_day + dt / 24 / 60 / 60;
  if (Math.ceil(new_day) > dpm[cal.current_month - 1]) {
    cal.current_month++;
    cal.current_day = new_day - Math.floor(new_day);
    if (cal.current_month > 12) { cal.current_month = 1; cal.current_year++; }
  } else {
    cal.current_day = new_day;
  }
}

// Fortran list-directed READ emulation, used for the initial-conditions file. Each READ starts
// on a new record (line) and continues onto following lines until it has all its values.
// This matters: LakeEnsemblR writes init_cond.dat WITHOUT a salinity column (6 columns), but
// Simstrat 3.0.1 reads 7 values per row (z, U, V, T, S, k, eps). The original binary therefore
// reads S <- k column, k <- eps column, eps <- the first value (depth) of the NEXT line, and skips
// every second line. Reproduced here on purpose, because it sets the initial k, eps and S.
export function readInitialConditions(text) {
  const lines = text.split(/\r?\n/);
  let li = 1;                                   // skip header (line 0)
  const rows = [];
  for (;;) {
    while (li < lines.length && lines[li].trim() === '') li++;   // empty records are skipped by list-directed input
    if (li >= lines.length) break;
    const vals = [];
    let eof = false;
    while (vals.length < 7) {
      if (li >= lines.length) { eof = true; break; }
      const toks = lines[li].trim().split(/[\s,]+/).filter((t) => t !== '');
      li++;
      for (const t of toks) { if (vals.length < 7) vals.push(parseFloat(t)); }
    }
    if (eof) break;                              // end= branch: the incomplete row is dropped
    rows.push({ z: vals[0], U: vals[1], V: vals[2], T: vals[3], S: vals[4], k: vals[5], eps: vals[6] });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// MODULE strat_grid (equidistant grid only)
// ---------------------------------------------------------------------------------------------
class StaggeredGrid {
  // morph: [{depth (m, >= 0, increasing downward), area}] as in hypsograph.dat (first row depth 0)
  constructor(nz_grid, morph) {
    // read_grid_config: hypsograph is read top->bottom (z = 0, -0.1, ...) then reversed
    const num_read = morph.length;
    const z_A_read = new Float64Array(num_read + 1), A_read = new Float64Array(num_read + 1);
    for (let i = 1; i <= num_read; i++) {
      z_A_read[i] = -(-morph[num_read - i].depth);   // z_tmp is the (negative) depth in the file
      A_read[i] = morph[num_read - i].area;
    }
    // In the .par/hypsograph the depths are written negative (0, -0.1, ..., -1.0); morph.depth is
    // positive, so z_tmp = -depth and z_A_read = -z_tmp(reversed) = depth(reversed).
    this.max_depth = z_A_read[1] - z_A_read[num_read];
    this.nz_grid = nz_grid;
    // init_morphology
    this.z_zero = z_A_read[1];
    for (let i = 1; i <= num_read; i++) z_A_read[i] = this.z_zero - z_A_read[i];
    // init_grid_points (equidistant)
    const nz = nz_grid;
    this.h = new Float64Array(nz + 2);
    this.h[0] = 0; this.h[nz + 1] = 0;
    for (let i = 1; i <= nz; i++) this.h[i] = this.max_depth / nz;
    // memory_init
    this.z_volume = new Float64Array(nz + 1);      // 0:nz
    this.layer_depth = new Float64Array(nz + 1);   // 0:nz
    this.z_face = new Float64Array(nz + 2);        // 1:nz+1
    this.Az = new Float64Array(nz + 2);
    this.Az_vol = new Float64Array(nz + 1);
    this.dAz = new Float64Array(nz + 1);
    this.AreaFactor_1 = new Float64Array(nz + 1); this.AreaFactor_2 = new Float64Array(nz + 1);
    this.AreaFactor_k1 = new Float64Array(nz + 1); this.AreaFactor_k2 = new Float64Array(nz + 1);
    this.AreaFactor_eps = new Float64Array(nz + 1); this.meanint = new Float64Array(nz + 1);
    // init_z_axes
    const nint6 = (x) => Math.round(1e6 * x) / 1e6;  // nint(1e6*x)/1e6 (Fortran nint rounds half away from 0)
    this.z_volume[1] = 0.0; this.z_face[1] = 0.0;
    for (let i = 1; i <= nz; i++) {
      this.z_volume[i] = this.z_volume[i - 1] + 0.5 * (this.h[i - 1] + this.h[i]);
      this.z_volume[i - 1] = nint6(this.z_volume[i - 1]);
    }
    this.z_volume[nz] = nint6(this.z_volume[nz]);
    for (let i = 2; i <= nz + 1; i++) {
      this.z_face[i] = this.z_face[i - 1] + this.h[i - 1];
      this.z_face[i - 1] = nint6(this.z_face[i - 1]);
    }
    this.z_face[nz + 1] = nint6(this.z_face[nz + 1]);
    for (let i = 1; i <= nz; i++) this.layer_depth[i] = this.z_zero - this.z_volume[i];
    // init_areas
    interp(z_A_read, A_read, num_read, this.z_face, this.Az, nz + 1);
    interp(z_A_read, A_read, num_read, this.z_volume, this.Az_vol, nz);
    for (let i = 1; i <= nz; i++) this.dAz[i] = (this.Az[i + 1] - this.Az[i]) / (this.z_face[i + 1] - this.z_face[i]);
    this.nz_occupied = nz;
    this.h_old = 0;
  }
  updateNz() {
    this.ubnd_vol = this.nz_occupied; this.ubnd_fce = this.nz_occupied + 1;
    this.length_vol = this.nz_occupied; this.length_fce = this.nz_occupied + 1;
  }
  updateDepth(new_depth) {
    const nz_grid = this.nz_grid, z_face = this.z_face, z_volume = this.z_volume, h = this.h, Az = this.Az;
    for (let i = 1; i <= nz_grid + 1; i++) {
      if (z_face[i] >= (this.z_zero - new_depth)) {
        const zmax = z_face[i];
        z_face[i] = this.z_zero - new_depth;
        z_volume[i - 1] = (z_face[i] + z_face[i - 1]) / 2;
        h[i - 1] = z_face[i] - z_face[i - 1];
        Az[i] = Az[i - 1] + h[i - 1] / (zmax - z_face[i - 1]) * (Az[i] - Az[i - 1]);
        this.nz_occupied = i - 1;
        this.h_old = h[this.nz_occupied];
        if (h[this.nz_occupied] <= 0.5 * h[this.nz_occupied - 1]) {
          const nzo = this.nz_occupied;
          z_face[nzo] = z_face[nzo + 1];
          z_volume[nzo - 1] = (z_face[nzo] + z_face[nzo - 1]) / 2;
          h[nzo - 1] = h[nzo] + h[nzo - 1];
          this.h_old = h[nzo - 1];
          this.nz_occupied = nzo - 1;
        }
        break;
      }
    }
    this.updateNz();
  }
  updateAreaFactors() {
    const Az = this.Az, h = this.h, nz = this.nz_occupied;
    for (let i = 1; i <= nz; i++) {
      this.AreaFactor_1[i] = -4 * Az[i] / (h[i] + h[i - 1]) / h[i] / (Az[i + 1] + Az[i]);
      this.AreaFactor_2[i] = -4 * Az[i + 1] / (h[i] + h[i + 1]) / h[i] / (Az[i + 1] + Az[i]);
    }
    for (let i = 1; i <= nz - 1; i++) {
      this.AreaFactor_k1[i] = -(Az[i + 1] + Az[i]) / (h[i] + h[i + 1]) / h[i] / Az[i + 1];
      this.AreaFactor_k2[i] = -(Az[i + 1] + Az[i + 2]) / (h[i] + h[i + 1]) / h[i + 1] / Az[i + 1];
      this.AreaFactor_eps[i] = 0.5 * ((Az[i + 1] - Az[i]) / h[i] + (Az[i + 2] - Az[i + 1]) / h[i + 1]) / Az[i + 1];
    }
    this.AreaFactor_k1[nz] = 0; this.AreaFactor_k2[nz] = 0; this.AreaFactor_eps[nz] = 0;
    for (let i = 1; i <= nz; i++) this.meanint[i] = 2.0 / (h[i] + h[i + 1]);
    this.volume = 0;
    for (let i = 1; i <= nz; i++) this.volume = this.volume + 0.5 * h[i] * (Az[i] + Az[i + 1]);
  }
  interpolateToVol(z, y, num_z, yi) { interp(z, y, num_z, this.z_volume, yi, this.nz_grid); }
  interpolateToFace(z, y, num_z, yi) { interp(z, y, num_z, this.z_face, yi, this.nz_grid); }
  // grid_interpolate_from_vol / _face with output_depth_reference = 'surface'
  fromVolSurface(y, zout, n) {
    const nv = this.ubnd_vol, zm = new Float64Array(nv + 1), top = this.z_face[this.ubnd_fce];
    zm[1] = this.z_face[1] - top;
    for (let i = 2; i <= nv - 1; i++) zm[i] = this.z_volume[i] - top;
    zm[nv] = 0;
    return interpNan(zm, y, nv, zout, n);
  }
}

// ---------------------------------------------------------------------------------------------
// MODULE strat_solver: SUBROUTINE solve_tridiag_thomas
// ---------------------------------------------------------------------------------------------
function solveThomas(ld, md, ud, rhs, x, ubnd, ru, qu) {
  ru[ubnd] = ud[ubnd] / md[ubnd];
  qu[ubnd] = rhs[ubnd] / md[ubnd];
  for (let i = ubnd - 1; i >= 2; i--) {
    ru[i] = ud[i] / (md[i] - ld[i] * ru[i + 1]);
    qu[i] = (rhs[i] - ld[i] * qu[i + 1]) / (md[i] - ld[i] * ru[i + 1]);
  }
  qu[1] = (rhs[1] - ld[1] * qu[2]) / (md[1] - ld[1] * ru[2]);
  x[1] = qu[1];
  for (let i = 2; i <= ubnd; i++) x[i] = qu[i] - ru[i] * x[i - 1];
}

// ---------------------------------------------------------------------------------------------
// The simulation
// ---------------------------------------------------------------------------------------------
/**
 * @param {object} input
 *   input.config, input.params    ModelConfig / ModelParameters of simstrat.par (see DEFAULTS)
 *   input.grid                    number of grid cells (equidistant), "Input.Grid"
 *   input.morphology              [{depth, area}] from hypsograph.dat, depth positive downward
 *   input.initialConditions       rows {z (<= 0), U, V, T, S, k, eps} (see readInitialConditions)
 *   input.forcing                 {t: [days since Jan 1 of start year], cols: [[u10],[v10],[Ta],[sw],[vap],[lw],[precip]]}
 *   input.absorption              {t: [days], z: [depths m], values: [[per depth] per time]}
 *   input.simulation              {timestep (s), startYear, startDay, endDay}
 *   input.output                  {depthInterval (m), every: 1}  (output each `every` steps)
 * @param {object} [opts]
 *   opts.fixSnowOnWater  false (default) = reproduce Simstrat 3.0.1, which can leave snow on open water (see iceUpdate)
 *   opts.fixEndTime  false (default) = reproduce Simstrat 3.0.1, which stops at 00:00 of the last day
 *                    (it floors the fractional end day to 0 s); true = run to End d.
 * @returns {object} {t: Float64Array days, T: [Float64Array per output depth], zout, TotalIceH, BlackIceH,
 *                    WhiteIceH, SnowH, final}
 */
export function runSimstrat(input, opts = {}) {
  const cfg = { ...DEFAULTS.config, ...input.config };
  const par = { ...DEFAULTS.params, ...input.params };

  // Configuration checks for the parts that were not ported
  if (cfg.CoupleAED2) notPorted('Simstrat AED2 coupling');
  if (cfg.InflowMode === 2) notPorted('Simstrat density-driven inflow (InflowMode 2, strat_lateral LateralRhoModule)');
  if (cfg.InflowMode === 1 && !input.lateral) throw new Error('Simstrat: InflowMode 1 needs input.lateral {Qin, Qout, Tin, Sin}');
  if (cfg.UseFilteredWind) notPorted('Simstrat filtered wind');
  if (cfg.PressureGradients !== 0) notPorted('Simstrat pressure gradients');
  if (cfg.TurbulenceModel !== 1) notPorted('Simstrat turbulence model other than k-epsilon');
  if (cfg.Forcing === 1 || cfg.Forcing === 4) notPorted(`Simstrat forcing mode ${cfg.Forcing}`);
  if (!Number.isInteger(input.grid)) notPorted('Simstrat non-equidistant grid');
  if (cfg.WindDragModel === 1 && par.c10 > 0.1) throw new Error('Simstrat: C10 too high for wind drag model 1');
  if (cfg.WindDragModel > 1 && par.c10 < 0.1) throw new Error('Simstrat: C10 too low to serve as calibration parameter');

  const sim = input.simulation;
  const dt = sim.timestep;
  const start_datum = sim.startDay, end_datum = sim.endDay;

  // ---- grid and initial conditions (strat_inputfile) ----
  const grid = new StaggeredGrid(input.grid, input.morphology);
  const nzg = grid.nz_grid;
  const st = {
    U: new Float64Array(nzg + 1), V: new Float64Array(nzg + 1), T: new Float64Array(nzg + 1),
    S: new Float64Array(nzg + 1), dS: new Float64Array(nzg + 1), rho: new Float64Array(nzg + 1),
    avh: new Float64Array(nzg + 1),
    k: new Float64Array(nzg + 2), ko: new Float64Array(nzg + 2), eps: new Float64Array(nzg + 2),
    num: new Float64Array(nzg + 2), nuh: new Float64Array(nzg + 2), P: new Float64Array(nzg + 2),
    B: new Float64Array(nzg + 2), NN: new Float64Array(nzg + 2), cmue1: new Float64Array(nzg + 2),
    cmue2: new Float64Array(nzg + 2), P_Seiche: new Float64Array(nzg + 2), absorb: new Float64Array(nzg + 2),
    absorb_vol: new Float64Array(nzg + 1), rad: new Float64Array(nzg + 2), rad_vol: new Float64Array(nzg + 1),
    E_Seiche: 0, snow_h: 0, total_ice_h: 0, black_ice_h: 0, white_ice_h: 0, ice_temp: 0,
    snow_dens: C.rho_s_0, precip: 0, ha: 0, hw: 0, hk: 0, hv: 0, rad0: 0, uv10: 0, u_taub: 0,
    heat: 0, heat_snow: 0, heat_ice: 0, heat_snowice: 0, T_atm: 0, u10: 0, v10: 0, C10: 0,
    u_taus: 0, tx: 0, ty: 0, albedo_water: 0, SST: 0,
  };
  {
    const rows = input.initialConditions;
    const num_read = rows.length;
    if (num_read < 1) throw new Error('Simstrat: no initial conditions');
    const z_read = new Float64Array(num_read + 1);
    const v = { U: new Float64Array(num_read + 1), V: new Float64Array(num_read + 1), T: new Float64Array(num_read + 1),
      S: new Float64Array(num_read + 1), k: new Float64Array(num_read + 1), eps: new Float64Array(num_read + 1) };
    rows.forEach((r, i) => {
      if (r.z > 0) throw new Error('Simstrat: positive initial depth');
      z_read[i + 1] = Math.abs(r.z);
      for (const key of Object.keys(v)) v[key][i + 1] = r[key];
    });
    const z_ini_depth = z_read[1];
    grid.updateDepth(z_ini_depth);
    grid.lake_level = grid.z_face[grid.ubnd_fce];
    // reverse_in_place and conversion to height above the bottom
    const rev = (a) => { const b = a.slice(1, num_read + 1).reverse(); for (let i = 0; i < num_read; i++) a[i + 1] = b[i]; };
    rev(z_read);
    for (let i = 1; i <= num_read; i++) z_read[i] = grid.z_zero - z_read[i];
    for (const key of Object.keys(v)) rev(v[key]);
    if (num_read === 1) {
      warnOnce('simstrat-init-1row', 'Simstrat: only one row of initial conditions, water column homogeneous.');
      st.U.fill(v.U[1]); st.V.fill(v.V[1]); st.T.fill(v.T[1]); st.S.fill(v.S[1]); st.k.fill(v.k[1]); st.eps.fill(v.eps[1]);
    } else {
      grid.interpolateToVol(z_read, v.U, num_read, st.U);
      grid.interpolateToVol(z_read, v.V, num_read, st.V);
      grid.interpolateToVol(z_read, v.T, num_read, st.T);
      grid.interpolateToVol(z_read, v.S, num_read, st.S);
      grid.interpolateToFace(z_read, v.k, num_read, st.k);
      grid.interpolateToFace(z_read, v.eps, num_read, st.eps);
    }
  }
  grid.updateAreaFactors();

  // ---- MODULE strat_lateral (InflowMode 1, manual placement) + strat_advection ----
  // input.lateral = {Qin, Qout, Tin, Sin}, each like the Simstrat file: {nval_deep, nval_surface,
  // z: [depths: deep ones relative to the initial level, surface ones relative to the moving surface],
  // t: [days], values: [[per depth] per row]}. Units per metre of depth: Q [m2/s] (outflow negative),
  // T input = Q * T_in [degC m2/s], S input = Q * S_in [permille m2/s] (Simstrat 3 user manual).
  // Only a constant lake level is ported: if in- and outflow do not balance (dh != 0), the grid
  // would have to grow or shrink (grid_modify_top_box, advection merge/add box) => NOT PORTED.
  let lateralUpdate = null, advectionUpdate = null;
  if (cfg.InflowMode === 1) {
    const nzg1 = grid.nz_grid + 1;
    const files = [input.lateral.Qin, input.lateral.Qout, input.lateral.Tin, input.lateral.Sin];
    const nvars = 4;
    st.Q_inp = Array.from({ length: nvars + 1 }, () => new Float64Array(nzg1 + 1));
    st.Q_vert = new Float64Array(nzg + 2);
    grid.lake_level = grid.z_face[grid.ubnd_fce];
    grid.lake_level_old = grid.lake_level;
    const L = files.map((f) => ({
      f, row: 0, eof: 0, tb_start: 0, tb_end: 0, nval: f.nval_deep + f.nval_surface,
      z: new Float64Array(f.nval_deep + f.nval_surface + 1),
      Q_start: new Float64Array(nzg1 + 1), Q_end: new Float64Array(nzg1 + 1),
      Qs_start: new Float64Array(nzg1 + 1), Qs_end: new Float64Array(nzg1 + 1),
      Qs_read_start: new Float64Array(nzg1 + 1), Qs_read_end: new Float64Array(nzg1 + 1),
      Q_read_start: new Float64Array(nzg1 + 1), Q_read_end: new Float64Array(nzg1 + 1),
    }));
    const integrate = (x, y, inty, num) => {          // utilities: Integrate (1-based)
      inty[1] = 0;
      for (let k = 2; k <= num; k++) inty[k] = inty[k - 1] + 0.5 * (x[k] - x[k - 1]) * (y[k] + y[k - 1]);
    };
    const toFaceFromSecond = (z, y, num, yi) => interp(z, y, num, grid.z_face, yi, grid.nz_grid, 1, 1);
    // integrate + interpolate one record (deep part, then surface part) into Q*, Qs*
    const process = (l, vals, Qread, Qface, Qsread, Qsface) => {
      const nd = l.f.nval_deep, ns = l.f.nval_surface;
      if (nd > 0) {
        const zd = new Float64Array(nd + 1), yd = new Float64Array(nd + 1);
        for (let j = 1; j <= nd; j++) { zd[j] = l.z[j]; yd[j] = vals[j - 1]; }
        integrate(zd, yd, Qread, nd);
        toFaceFromSecond(zd, Qread, nd, Qface);
      }
      if (ns > 0) {
        const zs = new Float64Array(ns + 1), ys = new Float64Array(ns + 1);
        for (let j = 1; j <= ns; j++) { zs[j] = l.z[nd + j]; ys[j] = vals[nd + j - 1]; }
        integrate(zs, ys, Qsread, ns);
        toFaceFromSecond(zs, Qsread, ns, Qsface);
      }
    };
    const surfaceToFace = (l, Qsread, Qsface) => {       // re-interpolation after a level change
      const nd = l.f.nval_deep, ns = l.f.nval_surface;
      const zs = new Float64Array(ns + 1);
      for (let j = 1; j <= ns; j++) zs[j] = l.z[nd + j];
      toFaceFromSecond(zs, Qsread, ns, Qsface);
    };
    lateralUpdate = (first) => {
      const ubf = grid.ubnd_fce, ubv = grid.ubnd_vol;
      for (let i = 1; i <= nvars; i++) {
        const l = L[i - 1], f = l.f, Q_inp = st.Q_inp[i];
        if (first) {
          l.eof = 0;
          for (let j = 1; j <= l.nval; j++) l.z[j] = f.z[j - 1];
          for (let j = 1; j <= f.nval_deep; j++) l.z[j] = grid.z_zero + l.z[j];
          for (let j = f.nval_deep + 1; j <= l.nval; j++) l.z[j] = grid.lake_level + l.z[j];
          if (f.t.length < 1 || l.nval < 1) {          // label 9: no data
            warnOnce(`simstrat-lateral-nodata-${i}`, `Simstrat: no data found in inflow file ${i}. Values set to zero.`);
            l.eof = 1; Q_inp.fill(0); l.Q_start.fill(0); l.Qs_start.fill(0);
            continue;
          }
          l.tb_start = f.t[0];
          process(l, f.values[0], l.Q_read_start, l.Q_start, l.Qs_read_start, l.Qs_start);
          l.row = 1;
          if (f.t.length < 2) l.eof = 1;            // label 7
          else {
            l.tb_end = f.t[1];
            process(l, f.values[1], l.Q_read_end, l.Q_end, l.Qs_read_end, l.Qs_end);
            l.row = 2;
          }
        } else if (l.eof === 1 && f.t.length < 1) { continue; }
        if (grid.lake_level !== grid.lake_level_old && f.nval_surface > 0) {
          for (let j = f.nval_deep + 1; j <= l.nval; j++) l.z[j] = l.z[j] - grid.lake_level_old + grid.lake_level;
          surfaceToFace(l, l.Qs_read_start, l.Qs_start);
          surfaceToFace(l, l.Qs_read_end, l.Qs_end);
        }
        let atEnd = false;
        if (datum <= l.tb_start || l.eof === 1) atEnd = true;
        else {
          while (!(datum >= l.tb_start && datum <= l.tb_end)) {
            l.tb_start = l.tb_end;
            l.Q_start.set(l.Q_end); l.Qs_start.set(l.Qs_end); l.Qs_read_start.set(l.Qs_read_end);
            if (l.row >= f.t.length) { l.eof = 1; atEnd = true; break; }   // label 7
            l.tb_end = f.t[l.row];
            process(l, f.values[l.row], l.Q_read_end, l.Q_end, l.Qs_read_end, l.Qs_end);
            l.row++;
          }
        }
        if (atEnd) { for (let j = 1; j <= ubf; j++) Q_inp[j] = l.Q_start[j] + l.Qs_start[j]; continue; }
        for (let j = 1; j <= ubf; j++) {
          Q_inp[j] = (l.Q_start[j] + l.Qs_start[j]) + (datum - l.tb_start) / (l.tb_end - l.tb_start) *
            (l.Q_end[j] + l.Qs_end[j] - l.Q_start[j] - l.Qs_start[j]);
        }
      }
      // Q_vert: integrated net water input from the bottom (face grid, m3/s)
      st.Q_vert[1] = 0;
      for (let j = 2; j <= ubf; j++) st.Q_vert[j] = st.Q_inp[1][j] + st.Q_inp[2][j];
      // final Q_inp on the volume grid
      for (let i = 1; i <= nvars; i++) {
        const Q = st.Q_inp[i];
        for (let j = 1; j <= ubv; j++) Q[j] = Q[j + 1] - Q[j];
        Q[ubv + 1] = 0;
      }
    };
    // strat_advection: advection_update / do_update_statvars (constant lake level only)
    advectionUpdate = () => {
      const ubv = grid.ubnd_vol, ubf = grid.ubnd_fce, h = grid.h, Az = grid.Az, Qv = st.Q_vert;
      const dh = st.Q_vert[ubf] / Az[ubf] * dt;
      if (dh !== 0) {
        notPorted('Simstrat lake-level change (inflow and outflow do not balance: grid_modify_top_box, advection merge/add box)');
        throw new Error('Simstrat: lake-level change is not ported; use an outflow equal to the inflow');
      }
      const nzo = grid.nz_occupied;
      const AF = new Float64Array(nzo + 1);
      for (let i = 1; i <= nzo; i++) AF[i] = dt / ((Az[i] + Az[i + 1]) / 2 * h[i]);
      const dU = new Float64Array(ubv + 1), dV = new Float64Array(ubv + 1), dT = new Float64Array(ubv + 1), dS = new Float64Array(ubv + 1);
      for (let i = 1; i <= ubv; i++) {
        const top = (i === ubv && Qv[i + 1] > 0) ? 0 : 1;
        const oa = Qv[i + 1] > 0 ? 1 : 0, ob = Qv[i] < 0 ? 1 : 0;
        const c = -(top * oa * Qv[i + 1] - ob * Qv[i]);
        dU[i] = c * st.U[i]; dV[i] = c * st.V[i]; dT[i] = c * st.T[i]; dS[i] = c * st.S[i];
        if (i > 1 && Qv[i] > 0) {
          dU[i] = dU[i] + Qv[i] * st.U[i - 1]; dV[i] = dV[i] + Qv[i] * st.V[i - 1];
          dT[i] = dT[i] + Qv[i] * st.T[i - 1]; dS[i] = dS[i] + Qv[i] * st.S[i - 1];
        }
        if (i < ubv && Qv[i + 1] < 0) {
          dU[i] = dU[i] - Qv[i + 1] * st.U[i + 1]; dV[i] = dV[i] - Qv[i + 1] * st.V[i + 1];
          dT[i] = dT[i] - Qv[i + 1] * st.T[i + 1]; dS[i] = dS[i] - Qv[i + 1] * st.S[i + 1];
        }
      }
      for (let i = 1; i <= ubv; i++) {
        dT[i] = dT[i] + st.Q_inp[3][i] + st.Q_inp[2][i] * st.T[i];
        dS[i] = dS[i] + st.Q_inp[4][i] + st.Q_inp[2][i] * st.S[i];
      }
      for (let i = 1; i <= ubv; i++) {
        st.U[i] = st.U[i] + AF[i] * dU[i]; st.V[i] = st.V[i] + AF[i] * dV[i];
        st.T[i] = st.T[i] + AF[i] * dT[i]; st.S[i] = st.S[i] + AF[i] * dS[i];
      }
      const f = h[ubv] / (h[ubv] + dh);
      st.U[ubv] = st.U[ubv] * f; st.V[ubv] = st.V[ubv] * f; st.T[ubv] = st.T[ubv] * f; st.S[ubv] = st.S[ubv] * f;
    };
  }

  // ---- setup_model ----
  let cm0 = 0;
  if (cfg.StabilityFunction === 1) cm0 = 0.5625;
  if (cfg.StabilityFunction === 2) cm0 = 0.556171;
  const cde = cm0 ** 3;
  const sig_e = (C.kappa / cm0) ** 2 / (C.ce2 - C.ce1);
  const drag = (C.kappa / Math.log(1.0 + 30 / C.K_s * grid.h[1] / 2)) ** 2;
  const gamma = grid.Az[grid.ubnd_fce] / (grid.volume ** 1.5) / Math.sqrt(C.rho_0) * par.cd;
  let fgeo_add = null;
  if (par.hgeo !== 0) {
    fgeo_add = new Float64Array(nzg + 1);
    for (let i = 1; i <= nzg; i++) fgeo_add[i] = par.hgeo / C.rho_0 / C.cp * grid.dAz[i] / grid.Az[i + 1];
    if (grid.Az[1] !== 0) fgeo_add[1] = fgeo_add[1] + 2 * par.hgeo / C.rho_0 / C.cp * grid.Az[1] / ((grid.Az[1] + grid.Az[2]) * grid.h[1]);
  }
  let datum = start_datum;
  const simulation_time = [0, 0];
  let simulation_time_old = [0, -dt];

  // ---- albedo (forcing_init_albedo) ----
  const albedo_data = [];
  let lat_number = 0, cal = null;
  if (cfg.UserDefinedWaterAlbedo) {
    st.albedo_water = par.wat_albedo;
  } else {
    cal = initCalendar(sim.startYear, datum);
    const north = [
      [0.069, 0.065, 0.063, 0.063, 0.065, 0.066, 0.065, 0.063, 0.063, 0.065, 0.068, 0.070],
      [0.076, 0.070, 0.065, 0.063, 0.063, 0.064, 0.063, 0.063, 0.064, 0.069, 0.075, 0.079],
      [0.091, 0.079, 0.070, 0.065, 0.064, 0.064, 0.064, 0.064, 0.068, 0.076, 0.089, 0.097],
      [0.121, 0.097, 0.078, 0.069, 0.066, 0.065, 0.066, 0.068, 0.075, 0.091, 0.116, 0.132],
      [0.178, 0.131, 0.095, 0.077, 0.071, 0.070, 0.070, 0.075, 0.088, 0.120, 0.169, 0.198],
      [0.263, 0.193, 0.127, 0.093, 0.080, 0.077, 0.079, 0.088, 0.114, 0.174, 0.249, 0.294],
      [0.340, 0.281, 0.185, 0.122, 0.099, 0.095, 0.097, 0.113, 0.163, 0.254, 0.336, 0.325],
      [0.301, 0.337, 0.266, 0.178, 0.138, 0.123, 0.132, 0.163, 0.238, 0.329, 0.301, 1.000],
      [1.000, 0.301, 0.333, 0.253, 0.167, 0.133, 0.150, 0.226, 0.317, 0.301, 1.000, 1.000],
    ];
    const lat = par.lat;
    if (lat > 0) {
      for (const r of north) albedo_data.push(r);
      lat_number = lat < 10 ? 1 : lat < 20 ? 2 : lat < 30 ? 3 : lat < 40 ? 4 : lat < 50 ? 5 : lat < 60 ? 6 : lat < 70 ? 7 : lat < 80 ? 8 : 9;
    } else {
      // Southern hemisphere: the northern table shifted by six months (as in the Fortran data)
      for (const r of north) albedo_data.push([...r.slice(6), ...r.slice(0, 6)]);
      lat_number = lat > -10 ? 1 : lat > -20 ? 2 : lat > -30 ? 3 : lat > -40 ? 4 : lat > -50 ? 5 : lat > -60 ? 6 : lat > -70 ? 7 : lat > -80 ? 8 : 9;
    }
  }
  const updateAlbedo = () => {
    updateCalendar(cal, dt);
    const row = albedo_data[lat_number - 1];
    let a0, a1;
    if (cal.current_day < 16) {
      const prev = cal.current_month === 1 ? 12 : cal.current_month - 1;
      a0 = row[prev - 1]; a1 = row[cal.current_month - 1];
      st.albedo_water = a0 + (cal.current_day + 15) * (a1 - a0) / 30;
    } else {
      const next = cal.current_month === 12 ? 1 : cal.current_month + 1;
      a0 = row[cal.current_month - 1]; a1 = row[next - 1];
      st.albedo_water = a0 + (cal.current_day - 15) * (a1 - a0) / 30;
    }
  };

  // ---- forcing reader (forcing_read): linear interpolation in the forcing file ----
  const F = input.forcing;
  const nrec = F.t.length;
  let nval_offset;
  if (cfg.UseFilteredWind && cfg.IceModel === 0) nval_offset = 1;
  else if (cfg.IceModel === 1 && cfg.UseFilteredWind) nval_offset = 2;
  else if (cfg.IceModel === 1) nval_offset = 1;
  else nval_offset = 0;
  if (cfg.SnowModel === 1) warnOnce('simstrat-snow', 'Simstrat: the snow module is on; the last forcing column is precipitation [m/h].');
  const fr = { rec: 0, tb_start: 0, tb_end: 0, eof: 0, A_s: [], A_e: [] };
  const readRec = (nval) => {       // returns null at end of file
    if (fr.rec >= nrec) return null;
    const r = fr.rec++;
    const vals = [];
    for (let i = 0; i < nval; i++) vals.push(F.cols[i][r]);
    return { t: F.t[r], vals };
  };
  function forcingRead(nval, first) {
    if (first) {
      fr.rec = 0; fr.eof = 0;
      let r = readRec(nval);
      if (!r) throw new Error('Simstrat: unable to read forcing (no data)');
      fr.tb_start = r.t; fr.A_s = r.vals;
      if (datum < fr.tb_start) warnOnce('simstrat-forcing-late', 'Simstrat: first forcing date after simulation start time.');
      r = readRec(nval);
      if (!r) { fr.eof = 1; return fr.A_s.slice(); }
      fr.tb_end = r.t; fr.A_e = r.vals;
    }
    if (datum <= fr.tb_start || fr.eof === 1) return fr.A_s.slice();
    while (datum > fr.tb_end) {
      fr.tb_start = fr.tb_end;
      fr.A_s = fr.A_e.slice();
      const r = readRec(nval);
      if (!r) {
        fr.eof = 1;
        if (datum > fr.tb_start) warnOnce('simstrat-forcing-short', 'Simstrat: last forcing date before simulation end time.');
        return fr.A_s.slice();
      }
      fr.tb_end = r.t; fr.A_e = r.vals;
    }
    const w = (datum - fr.tb_start) / (fr.tb_end - fr.tb_start);
    return fr.A_s.map((a, i) => a + w * (fr.A_e[i] - a));
  }

  // ---- forcing_update ----
  function forcingUpdate(first) {
    const ub = grid.ubnd_vol;
    let T_surf;
    if ((st.snow_h + st.white_ice_h + st.black_ice_h) > 0) T_surf = par.freez_temp;
    else T_surf = st.T[ub];
    let A, F_glob, Vap_atm, Cloud = 0.5, H_A = 0, H_K, H_V, H_W, H_tot, heat0 = 0;
    const iceFglob = (sw) => {
      if (st.black_ice_h > 0 && st.white_ice_h === 0 && st.snow_h === 0) return sw * (1 - C.ice_albedo) * par.p_sw_ice;
      if (st.white_ice_h > 0 && st.snow_h === 0) return sw * (1 - C.snowice_albedo) * par.p_sw_ice;
      if (st.snow_h > 0) return sw * (1 - C.snow_albedo) * par.p_sw_ice;
      return sw * (1 - st.albedo_water) * par.p_sw_water;
    };
    if (cfg.Forcing === 2) {
      A = forcingRead(5 + nval_offset, first);
      st.u10 = A[0] * par.f_wind; st.v10 = A[1] * par.f_wind; st.T_atm = A[2];
      A[3] = Math.max(A[3], 0.0); F_glob = iceFglob(A[3]);
      Vap_atm = A[4]; Cloud = 0.5;
      if (cfg.SnowModel === 1) st.precip = Math.max(A[5], 0.0);
    } else if (cfg.Forcing === 3) {
      A = forcingRead(6 + nval_offset, first);
      st.u10 = A[0] * par.f_wind; st.v10 = A[1] * par.f_wind; st.T_atm = A[2];
      A[3] = Math.max(A[3], 0.0); F_glob = iceFglob(A[3]);
      Vap_atm = A[4]; Cloud = A[5];
      if (Cloud < -1e-6 || Cloud > 1.000001) throw new Error('Simstrat: cloudiness should always be between 0 and 1.');
      if (cfg.SnowModel === 1) st.precip = Math.max(A[6], 0.0);
    } else if (cfg.Forcing === 5) {
      A = forcingRead(6 + nval_offset, first);
      st.u10 = A[0] * par.f_wind; st.v10 = A[1] * par.f_wind; st.T_atm = A[2];
      A[3] = Math.max(A[3], 0.0); F_glob = iceFglob(A[3]);
      Vap_atm = A[4]; H_A = A[5];
      if (cfg.SnowModel === 1) st.precip = Math.max(A[6], 0.0);
    } else {
      throw new Error(`Simstrat: forcing mode ${cfg.Forcing} not ported`);
    }
    st.uv10 = Math.sqrt(st.u10 ** 2 + st.v10 ** 2);
    void heat0;
    // Heat fluxes (forcing 2, 3 and 5)
    if (st.black_ice_h + st.white_ice_h === 0) {           // Free water
      let fu = Math.sqrt((2.7 * Math.max(0.0, (T_surf - st.T_atm) / (1 - 0.378 * Vap_atm / par.p_air)) ** 0.333) ** 2 + (0.6072 * 3.1 * st.uv10) ** 2);
      fu = fu * par.p_windf;
      let Vap_wat = 10 ** ((0.7859 + 0.03477 * T_surf) / (1 + 0.00412 * T_surf));
      Vap_wat = Vap_wat * (1 + 1e-6 * par.p_air * (4.5 + 0.00006 * T_surf ** 2));
      if (cfg.Forcing !== 5) {
        const Ta = st.T_atm + 273.15;
        H_A = (1 - C.r_a) * ((1 - 0.84 * Cloud) * (59.38 + 113.7 * (Ta / 273.16) ** 6
          + 96.96 * Math.sqrt(465 * Vap_atm / Ta * 0.04)) / 5.67e-8 / Ta ** 4 + 0.84 * Cloud) * 5.67e-8 * Ta ** 4;
      }
      H_A = H_A * par.p_lw;
      H_W = -C.emiss_water * C.sig * (T_surf + 273.15) ** 4;
      H_K = -C.B0 * fu * (T_surf - st.T_atm);
      H_V = -fu * (Vap_wat - Vap_atm);
      st.heat = H_A + H_W + H_K + H_V + F_glob * par.beta_sol;
      st.rad0 = F_glob * (1 - par.beta_sol);
      st.heat_snow = 0; st.heat_snowice = 0; st.heat_ice = 0;
    } else if (st.black_ice_h > 0 || st.white_ice_h > 0) { // Ice cover
      if (st.T_atm >= par.freez_temp) {                   // Melting occurs when air temp above freezing
        let emissivity;
        if (st.snow_h === 0) emissivity = C.emiss_ice;
        else emissivity = 5.0e-4 * st.snow_dens + 6.75e-1;
        if (cfg.Forcing !== 5) H_A = (C.Ha_a + C.Ha_b * (Vap_atm ** (1.0 / 2.0))) * (1 + C.Ha_c * Cloud ** 2) * C.sig * (st.T_atm + 273.15) ** 4;
        H_W = -emissivity * C.sig * (T_surf + 273.15) ** 4;
        H_K = C.rho_air * C.cp_air * C.Hk_CH * (st.T_atm - T_surf) * st.uv10;
        const sh_c = 0.622 / par.p_air;
        const qa = sh_c * Vap_atm;
        const q0 = sh_c * 6.11;
        H_V = C.rho_air * (C.l_h + C.l_e) * C.Hv_CE * (qa - q0) * st.uv10;
      } else {
        H_A = 0; H_W = 0; H_K = 0; H_V = 0;
      }
      H_tot = H_A + H_W + H_K + H_V;
      if (H_tot < 0) H_tot = 0;
      const ext = Math.exp(-C.lambda_snow * st.snow_h - C.lambda_snowice * st.white_ice_h - C.lambda_ice * st.black_ice_h);
      st.heat = F_glob * ext * par.beta_sol;
      st.rad0 = F_glob * ext * (1 - par.beta_sol);
      const F_snow = F_glob * (1 - Math.exp(-C.lambda_snow * st.snow_h));
      const F_snowice = F_glob * (Math.exp(-C.lambda_snow * st.snow_h) - Math.exp(-C.lambda_snow * st.snow_h - C.lambda_snowice * st.white_ice_h));
      const F_ice = F_glob * (Math.exp(-C.lambda_snow * st.snow_h - C.lambda_snowice * st.white_ice_h) - ext);
      if (F_snow < 0 || F_snowice < 0 || F_ice < 0 || st.heat < 0 || st.rad0 < 0) throw new Error('Simstrat: negative heat flux not allowed for melting.');
      const s = st.snow_h, w = st.white_ice_h, b = st.black_ice_h;
      if (s > 0 && w > 0 && b > 0) { st.heat_snow = H_tot + F_snow; st.heat_snowice = F_snowice; st.heat_ice = F_ice; }
      else if (s > 0 && w > 0 && b === 0) { st.heat_snow = H_tot + F_snow; st.heat_snowice = F_snowice; st.heat_ice = 0; }
      else if (s > 0 && w === 0 && b > 0) { st.heat_snow = H_tot + F_snow; st.heat_snowice = 0; st.heat_ice = F_ice; }
      else if (s === 0 && w > 0 && b > 0) { st.heat_snow = 0; st.heat_snowice = H_tot + F_snowice; st.heat_ice = F_ice; }
      else if (s === 0 && w === 0 && b > 0) { st.heat_snow = 0; st.heat_snowice = 0; st.heat_ice = H_tot + F_ice; }
      else if (s === 0 && w > 0 && b === 0) { st.heat_snow = 0; st.heat_snowice = H_tot + F_snowice; st.heat_ice = 0; }
      st.u10 = 0; st.v10 = 0; st.uv10 = 0;
    }
    st.ha = H_A; st.hw = H_W; st.hk = H_K; st.hv = H_V;
    if (cfg.IceModel === 0) {
      if (st.T[ub] < 0 && st.heat < 0) { st.heat = 0; st.T[ub] = 0; }
    }
    // Wind drag
    if (cfg.WindDragModel === 1) st.C10 = par.c10;
    else if (cfg.WindDragModel === 2) st.C10 = par.c10 * (-0.000000712 * st.uv10 ** 2 + 0.00007387 * st.uv10 + 0.0006605);
    else if (cfg.WindDragModel === 3) {
      if (st.uv10 <= 0.1) st.C10 = par.c10 * 0.06215;
      else if (st.uv10 <= 3.85) st.C10 = par.c10 * 0.0044 * st.uv10 ** (-1.15);
      else st.C10 = par.c10 * (-0.000000712 * st.uv10 ** 2 + 0.00007387 * st.uv10 + 0.0006605);
    }
    const tau = st.C10 * C.rho_air / C.rho_0 * st.uv10 ** 2;
    st.u_taus = Math.sqrt(tau);
    st.tx = st.C10 * C.rho_air / C.rho_0 * st.uv10 * st.u10;
    st.ty = st.C10 * C.rho_air / C.rho_0 * st.uv10 * st.v10;
  }

  // ---- absorption (absorption_update) ----
  const Ab = input.absorption;
  const ab = { line: 0, tb_start: 0, tb_end: 0, eof: 0, nval: Ab.z.length,
    z_absorb: new Float64Array(Ab.z.length + 1), start: new Float64Array(nzg + 2), end: new Float64Array(nzg + 2) };
  for (let i = 1; i <= ab.nval; i++) ab.z_absorb[i] = Math.abs(Ab.z[i - 1]);
  const absToFace = (vals, out) => {
    const y = new Float64Array(ab.nval + 1);
    for (let i = 1; i <= ab.nval; i++) y[i] = vals[i - 1];
    grid.interpolateToFace(ab.z_absorb, y, ab.nval, out);
  };
  function absorptionUpdate(first) {
    const nz = grid.nz_occupied;
    if (first) {
      ab.eof = 0;
      if (Ab.t.length < 1) throw new Error('Simstrat: reading absorption file (no data found).');
      ab.tb_start = Ab.t[0];
      absToFace(Ab.values[0], ab.start);
      ab.line = 1;
      if (Ab.t.length < 2) { ab.eof = 1; for (let i = 1; i <= nz; i++) st.absorb[i] = ab.start[i]; return; }
      ab.tb_end = Ab.t[1];
      absToFace(Ab.values[1], ab.end);
      ab.line = 2;
    }
    if (datum <= ab.tb_start || ab.eof === 1) {
      for (let i = 1; i <= nz; i++) st.absorb[i] = ab.start[i];
      return;
    }
    while (datum > ab.tb_end) {
      ab.tb_start = ab.tb_end;
      for (let i = 1; i <= nz; i++) ab.start[i] = ab.end[i];
      if (ab.line >= Ab.t.length) {
        ab.eof = 1;
        for (let i = 1; i <= nz; i++) st.absorb[i] = ab.start[i];
        return;
      }
      ab.tb_end = Ab.t[ab.line];
      absToFace(Ab.values[ab.line], ab.end);
      ab.line++;
    }
    for (let i = 1; i <= nz; i++) st.absorb[i] = ab.start[i] + (datum - ab.tb_start) / (ab.tb_end - ab.tb_start) * (ab.end[i] - ab.start[i]);
    // interpolate_to_vol(z_face, absorb(1:nz), nz+1, absorb_vol(1:nz)): Fortran reads absorb(nz+1)
    // (never set, stays 0) as the nz+1-th value. absorb_vol is only diagnostic here.
    interp(grid.z_face, st.absorb, nz + 1, grid.z_volume, st.absorb_vol, nzg);
    st.absorb_vol[nz] = st.absorb_vol[nz - 1];
  }

  // ---- stability (strat_stability) ----
  function stabilityUpdate() {
    const ubf = grid.ubnd_fce, ubv = grid.ubnd_vol;
    const buoy = new Float64Array(ubv + 1);
    for (let i = 1; i <= ubv; i++) {
      st.rho[i] = calcDensity(st.T[i], st.S[i]);
      buoy[i] = -C.g * (st.rho[i] / C.rho_0 - 1.0);
    }
    for (let i = 2; i <= ubf - 1; i++) st.NN[i] = grid.meanint[i - 1] * (buoy[i] - buoy[i - 1]);
    st.NN[1] = st.NN[2];
    st.NN[ubf] = st.NN[ubf - 1];
    if (cfg.StabilityFunction === 1) {
      for (let i = 1; i <= nzg + 1; i++) { st.cmue1[i] = C.cmue; st.cmue2[i] = C.cmue / C.Prndtl; }
    } else if (cfg.StabilityFunction === 2) {
      const beta = new Float64Array(ubf + 1);
      for (let i = 1; i <= ubf; i++) beta[i] = st.NN[i] * (st.k[i] / st.eps[i]) ** 2;
      beta[1] = 0; beta[ubf] = 0;
      for (let i = 2; i <= ubf - 1; i++) {
        let gh = -(cde ** 2) * 0.5 * beta[i];
        if (gh > 0.02) gh = gh - (gh - 0.02) ** 2 / (gh + 0.0233 - 2 * 0.02);
        if (gh < -0.28) gh = -0.28;
        let sm = 1.0 - 3 * C.c1 - 6 * C.a1 / C.b1 - 3 * C.a2 * gh * ((C.b2 - 3 * C.a2) * (1.0 - 6 * C.a1 / C.b1) - 3 * C.c1 * (C.b2 + 6 * C.a1));
        sm = C.a1 * sm / ((1.0 - 3 * C.a2 * gh * (6 * C.a1 + C.b2)) * (1.0 - 9 * C.a1 * C.a2 * gh));
        const sh = C.a2 * (1.0 - 6 * C.a1 / C.b1) / (1.0 - 3 * C.a2 * gh * (6 * C.a1 + C.b2));
        st.cmue1[i] = Math.sqrt(2.0) * cde * sm;
        st.cmue2[i] = Math.sqrt(2.0) * cde * sh;
      }
    }
    st.cmue1[1] = st.cmue1[2]; st.cmue2[1] = st.cmue2[2];
    st.cmue1[ubf] = st.cmue1[ubf - 1]; st.cmue2[ubf] = st.cmue2[ubf - 1];
  }

  // ---- Euler implicit discretizations + Thomas solver ----
  const W = { ld: new Float64Array(nzg + 2), md: new Float64Array(nzg + 2), ud: new Float64Array(nzg + 2),
    rhs: new Float64Array(nzg + 2), src: new Float64Array(nzg + 2), bnd: new Float64Array(nzg + 2),
    ru: new Float64Array(nzg + 2), qu: new Float64Array(nzg + 2) };
  function solveMFQ(variable, nu) {      // volume-grid variables (U, V, T, S)
    const n = grid.ubnd_vol, { ld, md, ud, rhs, src, bnd } = W;
    ud[1] = 0.0;
    for (let i = 2; i <= n; i++) ud[i] = dt * nu[i] * grid.AreaFactor_1[i];
    for (let i = 1; i <= n - 1; i++) ld[i] = dt * nu[i + 1] * grid.AreaFactor_2[i];
    ld[n] = 0.0;
    for (let i = 1; i <= n; i++) { md[i] = 1.0 - ud[i] - ld[i] + bnd[i] * dt; rhs[i] = variable[i] + dt * src[i]; }
    solveThomas(ld, md, ud, rhs, variable, n, W.ru, W.qu);
  }
  function solveKEPS(variable, nu) {     // face-grid variables (k, eps)
    const n = grid.ubnd_fce, { ld, md, ud, rhs, src, bnd } = W;
    ud[1] = 0; ud[n] = 0; ld[1] = 0; ld[n] = 0;
    for (let i = 2; i <= n - 1; i++) {
      ud[i] = dt * nu[i - 1] * grid.AreaFactor_k1[i - 1];
      ld[i] = dt * nu[i] * grid.AreaFactor_k2[i - 1];
    }
    for (let i = 1; i <= n; i++) { md[i] = 1.0 - ud[i] - ld[i] + bnd[i] * dt; rhs[i] = variable[i] + dt * src[i]; }
    solveThomas(ld, md, ud, rhs, variable, n, W.ru, W.qu);
  }
  const zero = (a) => a.fill(0);

  // U and V (strat_windshear), pressure gradients off
  function updateUV(variable, stress_t) {
    const ubv = grid.ubnd_vol;
    zero(W.src);
    W.src[ubv] = stress_t / grid.h[ubv];
    const uv_norm1 = Math.sqrt(st.U[1] ** 2 + st.V[1] ** 2);
    W.bnd[1] = drag * uv_norm1 / grid.h[1];
    for (let i = 2; i <= ubv; i++) W.bnd[i] = 0;
    solveMFQ(variable, st.num);
  }
  // Temperature (strat_temp)
  function updateT() {
    const ubf = grid.ubnd_fce, ubv = grid.ubnd_vol;
    st.rad[ubf] = st.rad0 / C.rho_0 / C.cp;
    for (let i = ubf - 1; i >= 1; i--) {
      st.rad[i] = st.rad[i + 1] * Math.exp(-grid.h[i] * (st.absorb[ubf - i] + st.absorb[ubf + 1 - i]) / 2);
    }
    for (let i = 1; i <= ubv; i++) st.rad_vol[i] = st.rad[i + 1] - st.rad[i];
    for (let i = 1; i <= ubv; i++) W.src[i] = st.rad_vol[i] / grid.h[i];
    W.src[ubv] = W.src[ubv] + st.heat / C.rho_0 / C.cp / grid.h[ubv];
    for (let i = 1; i <= ubv; i++) W.bnd[i] = 0;
    if (fgeo_add) for (let i = 1; i <= ubv; i++) W.src[i] = W.src[i] + fgeo_add[i];
    solveMFQ(st.T, st.nuh);
  }
  // Salinity (strat_transport): only the external source dS (= 0 without inflow)
  function updateS() {
    for (let i = 1; i <= nzg; i++) W.src[i] = st.dS[i];
    for (let i = 1; i <= grid.ubnd_vol; i++) W.bnd[i] = 0;
    solveMFQ(st.S, st.nuh);
  }

  // ---- turbulence (strat_turbulence) ----
  function turbulenceUpdate() {
    const ubv = grid.ubnd_vol, ubf = grid.ubnd_fce;
    zero(st.P);
    for (let i = 2; i <= ubf - 1; i++) {
      st.P[i] = (st.U[i] - st.U[i - 1]) ** 2 + (st.V[i] - st.V[i - 1]) ** 2;
      st.P[i] = st.P[i] * st.num[i] * grid.meanint[i - 1] ** 2;
    }
    zero(st.B);
    for (let i = 2; i <= ubf - 1; i++) st.B[i] = -st.nuh[i] * st.NN[i];
    // seiche
    const minNN = 0;
    const distrib = new Float64Array(ubf + 1);
    for (let i = 2; i <= ubf - 1; i++) distrib[i] = Math.max(st.NN[i] ** par.q_nn, minNN) / grid.Az[i] * grid.dAz[i - 1];
    let a_seiche_local;
    if (cfg.SplitSeicheParameter) {
      let mx = -Infinity; for (let i = 2; i <= ubf - 1; i++) mx = Math.max(mx, st.NN[i]);
      a_seiche_local = mx >= par.strat_sumr ? par.a_seiche : par.a_seiche_w;
    } else {
      a_seiche_local = par.a_seiche;
    }
    if (a_seiche_local === 0) { zero(st.P_Seiche); return; }
    let f_norm = 0.0;
    if (cfg.SeicheNormalization === 1) {
      let mx = -Infinity; for (let i = 2; i <= ubf - 1; i++) mx = Math.max(mx, st.NN[i]);
      f_norm = (mx ** par.q_nn) * grid.Az[ubf] * C.rho_0;
    } else if (cfg.SeicheNormalization === 2) {
      for (let i = 2; i <= ubf - 1; i++) f_norm = f_norm + distrib[i] * grid.Az[i] * grid.h[i - 1];
      f_norm = f_norm * C.rho_0;
    }
    if (f_norm === 0.0) {
      for (let i = 2; i <= ubf - 1; i++) distrib[i] = 1 / grid.h[i - 1];
      f_norm = grid.Az[ubf] * C.rho_0;
    }
    const W10 = Math.sqrt(st.u10 ** 2 + st.v10 ** 2);
    const PW = a_seiche_local * grid.Az[ubf] * C.rho_air * st.C10 * W10 ** 3;
    let PS = st.E_Seiche ** 1.5 * gamma;
    st.E_Seiche = st.E_Seiche + (PW - PS) * dt;
    if (st.E_Seiche < 0.0) { PS = (PS * dt + st.E_Seiche) / dt; st.E_Seiche = 0.0; }
    for (let i = 2; i <= ubf - 1; i++) st.P_Seiche[i] = 1.0 / f_norm * distrib[i] * PS * (1.0 - 10 * Math.sqrt(par.cd));
    st.P_Seiche[1] = 0.0; st.P_Seiche[ubf] = 0.0;
  }

  const noFlux = cfg.FluxCondition === 1 && cfg.TurbulenceModel === 1;
  // ---- k (strat_keps) ----
  function updateK() {
    const ubf = grid.ubnd_fce, ubv = grid.ubnd_vol;
    zero(W.src); zero(W.bnd);
    for (let i = 1; i <= ubf; i++) st.ko[i] = st.k[i];
    for (let i = 2; i <= ubv - 1; i++) st.avh[i] = 0.5 / C.sig_k * (st.num[i] + st.num[i + 1]);
    if (noFlux) { st.avh[1] = 0.0; st.avh[ubv] = 0.0; }
    else {
      st.avh[1] = 2 * st.u_taub ** 4 / (st.eps[1] + st.eps[2]);
      st.avh[ubv] = 2 * st.u_taus ** 4 / (st.eps[ubf] + st.eps[ubf - 1]);
    }
    for (let i = 2; i <= ubf - 1; i++) {
      const Prod = st.P[i] + st.P_Seiche[i], Buoy = st.B[i], Diss = st.eps[i];
      let pplus, pminus;
      if (Prod + Buoy > 0) { pplus = Prod + Buoy; pminus = Diss; }
      else { pplus = Prod; pminus = Diss - Buoy; }
      W.src[i] = pplus;
      W.bnd[i] = pminus / st.k[i];
    }
    if (!noFlux) {
      const rhs_0 = st.u_taub ** 2 / Math.sqrt(cm0 * cde), rhs_ubnd = st.u_taus ** 2 / Math.sqrt(cm0 * cde);
      W.src[1] = -(st.k[1] / dt) + (rhs_0 / dt);
      W.src[ubf] = -(st.k[ubf] / dt) + (rhs_ubnd / dt);
    }
    solveKEPS(st.k, st.avh);
    if (noFlux) { st.k[1] = st.k[2]; st.k[ubf] = st.k[ubf - 1]; }
    for (let i = 1; i <= ubf; i++) if (st.k[i] < C.k_min) st.k[i] = C.k_min;
  }
  // ---- eps (strat_keps) ----
  function updateEps() {
    const ubf = grid.ubnd_fce, ubv = grid.ubnd_vol, h = grid.h;
    zero(W.src); zero(W.bnd);
    for (let i = 1; i <= ubv; i++) st.avh[i] = 0.5 / sig_e * (st.num[i] + st.num[i + 1]);
    const flux = new Float64Array(ubf + 1);
    if (noFlux) {
      flux[1] = st.avh[1] * (cde * (st.ko[2] ** 1.5)) / (C.kappa * (C.K_s + 0.5 * h[1])) ** 2;
      flux[ubf] = st.avh[ubv] * (cde * (st.ko[ubf - 1] ** 1.5)) / (C.kappa * (C.z0 + 0.5 * h[ubv])) ** 2;
      for (let i = 2; i <= ubf - 1; i++) {
        flux[i] = st.num[i] / sig_e * (cde * (st.ko[i] ** 1.5) / (C.kappa * (C.z0 + 0.25 * (h[i - 1] + h[i]))) ** 2);
      }
      st.avh[1] = 0.0; st.avh[ubv] = 0.0;
    } else {
      st.avh[1] = 2 * st.u_taub ** 4 / sig_e / (st.eps[1] + st.eps[2]);
      st.avh[ubv] = 2 * st.u_taus ** 4 / sig_e / (st.eps[ubf] + st.eps[ubf - 1]);
    }
    for (let i = 2; i <= ubf - 1; i++) {
      const cee3 = st.B[i] > 0 ? 1.0 : C.ce3;
      const Prod = C.ce1 * st.eps[i] / st.ko[i] * (st.P[i] + st.P_Seiche[i]);
      const Buoy = cee3 * st.eps[i] / st.ko[i] * st.B[i];
      const Diss = C.ce2 * st.eps[i] * st.eps[i] / st.ko[i];
      let pplus, pminus;
      if (Prod + Buoy > 0) { pplus = Prod + Buoy; pminus = Diss; }
      else { pplus = Prod; pminus = Diss - Buoy; }
      W.src[i] = pplus;
      W.bnd[i] = pminus / st.eps[i];
    }
    if (noFlux) {
      for (let i = 2; i <= ubf - 1; i++) W.src[i] = W.src[i] + flux[i] * grid.AreaFactor_eps[i - 1];
      if (grid.Az[1] !== 0) W.src[2] = W.src[2] + flux[1] * (grid.Az[1] + grid.Az[2]) / (grid.Az[2] * (h[1] + h[2]));
      W.src[ubf - 1] = W.src[ubf - 1] + flux[ubf] * (grid.Az[ubf] + grid.Az[ubf - 1]) / (grid.Az[ubf - 1] * (h[ubv] + h[ubv - 1]));
    } else {
      const rhs_0 = st.u_taub ** 2 / Math.sqrt(cm0 * cde), rhs_ubnd = st.u_taus ** 2 / Math.sqrt(cm0 * cde);
      W.src[1] = -(st.eps[1] / dt) + (rhs_0 / dt);
      W.src[ubf] = -(st.eps[ubf] / dt) + (rhs_ubnd / dt);
    }
    solveKEPS(st.eps, st.avh);
    // post_solve
    if (noFlux) {
      st.eps[1] = st.eps[2] + (cde * (st.ko[2] ** 1.5) / (C.kappa * (C.K_s + h[1])) ** 2) * h[1];
      st.eps[ubf] = st.eps[ubf - 1] + (cde * (st.ko[ubf - 1] ** 1.5) / (C.kappa * (C.z0 + h[ubv])) ** 2) * h[ubv];
    }
    for (let i = 1; i <= ubf; i++) {
      const epslim = st.NN[i] > 0 ? 0.212 * st.k[i] * Math.sqrt(st.NN[i]) : C.eps_min;
      if (st.eps[i] < epslim) st.eps[i] = epslim;
      if (st.eps[i] < 0) warnOnce('simstrat-eps-neg', 'Simstrat: dissipation negative');
      st.num[i] = st.cmue1[i] * st.k[i] * st.k[i] / st.eps[i] + 1.5e-6;
      st.nuh[i] = st.cmue2[i] * st.k[i] * st.k[i] / st.eps[i] + 1.5e-7;
    }
    st.num[1] = C.kappa * st.u_taub * C.K_s + C.avh_min;
    st.num[ubf] = C.kappa * st.u_taus * C.z0 + C.avh_min;
  }

  // ---- ice (strat_ice) ----
  const snowOn = cfg.SnowModel === 1;
  function iceFormation() {
    const ub = grid.ubnd_vol;
    if (st.black_ice_h === 0) {
      const Freez_energy = (par.freez_temp - st.T[ub]) * C.cp * (grid.h[ub] * C.rho_0);
      st.black_ice_h = Freez_energy / C.l_h / (C.ice_dens * 1 * 1);
      st.T[ub] = par.freez_temp;
      st.ice_temp = 0;
    } else {
      const P_ice = 1 / (10 * st.black_ice_h);
      const P_snow = snowOn ? (C.k_ice * st.snow_h) / (C.k_snow * st.black_ice_h) : 0;
      const Pm = Math.max(P_snow, P_ice);
      st.ice_temp = (Pm * par.freez_temp + st.T_atm) / (1 + Pm);
      if (snowOn && st.snow_h > 0) {
        const snow_weight = st.snow_h * st.snow_dens * 1 * 1;
        const buoyancy_ice = st.black_ice_h * 1 * 1 * (C.rho_0 - C.ice_dens) + st.white_ice_h * 1 * 1 * (C.rho_0 - C.snowice_dens);
        if (snow_weight > buoyancy_ice) {
          const m = snow_weight - buoyancy_ice;
          st.snow_h = st.snow_h - m / st.snow_dens;
          st.white_ice_h = st.white_ice_h + m / st.snow_dens;
        }
      }
      st.black_ice_h = Math.sqrt(st.black_ice_h ** 2 + (2 * C.k_ice) / (C.ice_dens * C.l_h) * (par.freez_temp - st.ice_temp) * dt);
      st.T[ub] = par.freez_temp;
    }
    if (st.black_ice_h < 0) {
      st.heat = st.heat + (C.l_h * C.ice_dens * (-1 * st.black_ice_h) / dt);
      st.black_ice_h = 0;
    }
  }
  function snowBuild() {
    const snow_h_new = (st.precip / 3600) * dt * (C.rho_0 / C.rho_s_0);
    const Ws = (snow_h_new * C.rho_s_0) / (C.rho_0 * 1 * 1);
    const ChangSnowDens = st.snow_dens * C.C01 * Ws * Math.exp(-C.C02 * st.snow_dens) * dt;
    st.snow_h = st.snow_h * (st.snow_dens / (st.snow_dens + ChangSnowDens));
    st.snow_dens = st.snow_dens + ChangSnowDens;
    st.snow_dens = (st.snow_dens * st.snow_h + C.rho_s_0 * snow_h_new) / (st.snow_h + snow_h_new);
    st.snow_h = st.snow_h + snow_h_new;
    if (st.snow_dens > C.rho_s_max) st.snow_dens = C.rho_s_max;
  }
  function snowMelting() {
    const L = C.l_h + C.l_e;
    let Melt_energy1 = st.heat_snow * dt * 1 * 1;
    let MeltHeight1 = Melt_energy1 / L / (st.snow_dens * 1 * 1);
    if (MeltHeight1 < 0) { Melt_energy1 = 0; MeltHeight1 = 0; }
    st.snow_h = st.snow_h - MeltHeight1;
    if (st.snow_h < 0) {
      let Melt_ice = L * st.snow_dens * (1 * 1) * (-1 * st.snow_h);
      st.snow_h = 0;
      if (st.white_ice_h > 0) {
        let MeltHeightIce = Melt_ice / L / (C.snowice_dens * 1 * 1);
        st.white_ice_h = st.white_ice_h - MeltHeightIce;
        if (st.white_ice_h < 0) {
          Melt_ice = L * C.snowice_dens * (1 * 1) * (-1 * st.white_ice_h);
          st.white_ice_h = 0;
          MeltHeightIce = Melt_ice / L / (C.ice_dens * 1 * 1);
          st.black_ice_h = st.black_ice_h - MeltHeightIce;
          if (st.black_ice_h < 0) { st.heat = st.heat + (C.l_h * C.ice_dens * (-1 * st.black_ice_h) / dt); st.black_ice_h = 0; }
        }
      } else if (st.white_ice_h === 0 && st.black_ice_h > 0) {
        const MeltHeightIce = Melt_ice / L / (C.ice_dens * 1 * 1);
        st.black_ice_h = st.black_ice_h - MeltHeightIce;
        if (st.black_ice_h < 0) { st.heat = st.heat + (C.l_h * C.ice_dens * (-1 * st.black_ice_h) / dt); st.black_ice_h = 0; }
      }
    }
  }
  function iceMelting() {
    const L = C.l_h + C.l_e;
    let Melt_energy2 = st.heat_snowice * dt * 1 * 1;
    let Melt_energy3 = st.heat_ice * dt * 1 * 1;
    let MeltHeight2, MeltHeight3;
    if (st.snow_h === 0) MeltHeight2 = Melt_energy2 / L / (C.snowice_dens * 1 * 1);
    else if (st.snow_h > 0 && st.black_ice_h === 0) MeltHeight2 = Melt_energy2 / (C.l_h) / (C.snowice_dens * 1 * 1);
    else { st.heat_snow = Melt_energy2 / dt; snowMelting(); MeltHeight2 = 0; }
    if (MeltHeight2 < 0) { Melt_energy2 = 0; MeltHeight2 = 0; }
    if (st.snow_h + st.white_ice_h === 0) MeltHeight3 = Melt_energy3 / L / (C.ice_dens * 1 * 1);
    else MeltHeight3 = Melt_energy3 / (C.l_h) / (C.ice_dens * 1 * 1);
    if (MeltHeight3 < 0) { Melt_energy3 = 0; MeltHeight3 = 0; }
    st.white_ice_h = st.white_ice_h - MeltHeight2;
    let MeltHeightIce = 0;
    if (st.white_ice_h < 0 && st.black_ice_h > 0) {
      const Melt_ice = L * C.snowice_dens * (1 * 1) * (-1 * st.white_ice_h);
      st.white_ice_h = 0;
      MeltHeightIce = Melt_ice / L / (C.ice_dens * 1 * 1);
    } else if (st.white_ice_h < 0 && st.black_ice_h === 0) {
      st.heat = st.heat + (C.l_h * C.snowice_dens * (-1 * st.white_ice_h) / dt);
      st.white_ice_h = 0;
    }
    st.black_ice_h = st.black_ice_h - MeltHeight3 - MeltHeightIce;
    if (st.black_ice_h < 0) { st.heat = st.heat + (C.l_h * C.ice_dens * (-1 * st.black_ice_h) / dt); st.black_ice_h = 0; }
    st.ice_temp = 0;
  }
  function underneathMelting() {
    const ub = grid.ubnd_vol;
    let Melt_energy2 = (st.T[ub] - par.freez_temp) * C.cp * (grid.h[ub] * C.rho_0);
    let MeltHeight2 = 0;   // Fortran leaves it undefined if there is no ice; never reached then
    if (st.black_ice_h > 0) MeltHeight2 = Melt_energy2 / C.l_h / (C.ice_dens * 1 * 1);
    else if (st.black_ice_h === 0 && st.white_ice_h > 0) MeltHeight2 = Melt_energy2 / C.l_h / (C.snowice_dens * 1 * 1);
    if (MeltHeight2 < 0) { Melt_energy2 = 0; MeltHeight2 = 0; }
    st.T[ub] = par.freez_temp;
    if (st.black_ice_h > 0) st.black_ice_h = st.black_ice_h - MeltHeight2;
    else if (st.black_ice_h === 0 && st.white_ice_h > 0) st.white_ice_h = st.white_ice_h - MeltHeight2;
    if (st.black_ice_h < 0) { st.heat = st.heat + (C.l_h * C.ice_dens * (-1 * st.black_ice_h) / dt); st.black_ice_h = 0; }
    if (st.white_ice_h < 0) { st.heat = st.heat + C.l_h * (C.snowice_dens * (-1 * st.white_ice_h)) / dt; st.white_ice_h = 0; }
    if (st.white_ice_h === 0 && st.black_ice_h === 0 && st.snow_h > 0) {
      st.heat = st.heat + C.l_h * (st.snow_dens * (st.snow_h)) / dt;
      st.snow_h = 0;
      st.snow_dens = C.rho_s_0;
    }
  }
  function iceUpdate() {
    const ub = grid.ubnd_vol;
    if (par.freez_temp >= st.T[ub] && (st.black_ice_h + st.white_ice_h) === 0) iceFormation();
    else if ((st.black_ice_h + st.white_ice_h) > 0 && par.freez_temp >= st.T_atm) iceFormation();
    if (snowOn && par.snow_temp >= st.T_atm && (st.black_ice_h + st.white_ice_h) > 0 && st.precip > 0) snowBuild();
    if (par.freez_temp < st.T_atm && (st.black_ice_h + st.white_ice_h) > 0) {
      if (st.snow_h > 0 && par.snow_temp < st.T_atm && snowOn) snowMelting();
      if (st.white_ice_h + st.black_ice_h > 0) iceMelting();
      if (st.T[ub] > par.freez_temp && (st.white_ice_h + st.black_ice_h) > 0) underneathMelting();
    }
    // Simstrat 3.0.1 bug: when the ice melts from above while 0 < T_air <= snow_temp, the snow stays
    // on the open water (only underneath_melting removes it). The surface heat flux then treats the
    // water as 0 C snow and the water warms without limit (seen: 23 C in December). Reproduced by
    // default; opts.fixSnowOnWater removes the snow as underneath_melting does in this situation.
    if (st.white_ice_h + st.black_ice_h === 0 && st.snow_h > 0) {
      if (opts.fixSnowOnWater) { st.snow_h = 0; st.snow_dens = C.rho_s_0; }
      else warnOnce('simstrat-snow-on-water', 'Simstrat: snow is left on open water after the ice melted (a Simstrat 3.0.1 bug, kept ' +
        'so the results match the original). The water then warms unrealistically; turn on the fix in the model settings.');
    }
    st.total_ice_h = st.white_ice_h + st.black_ice_h;
  }

  // ---- output (InterpolatingLogger with thinning interval; every step by default) ----
  const outCfg = input.output ?? { depthInterval: 0.1 };
  if (outCfg.depths || outCfg.times || outCfg.reference === 'bottom') {
    notPorted('Simstrat output at listed depths/times or referenced to the bottom (only an interval of depths below the surface, every n steps)');
  }
  const every = outCfg.every ?? 1;
  const dz = outCfg.depthInterval;
  const zl = [0];
  {
    let i = 1;
    while ((grid.max_depth + 1e-6) > (dz - zl[i - 1])) { zl.push(zl[i - 1] - dz); i++; }
    zl.reverse();
  }
  const nout = zl.length;
  const zout = new Float64Array(nout + 1);
  zl.forEach((z, i) => { zout[i + 1] = z; });
  const res = { t: [], T: Array.from({ length: nout }, () => []), TotalIceH: [], BlackIceH: [], WhiteIceH: [], SnowH: [],
    zout: zl, HA: [], HW: [], HK: [], HV: [], Rad0: [] };
  const thinning = every;
  let next_out = [0, 0];
  const log = () => {
    // output_helper_init: write when simulation_time_old < next_out <= simulation_time
    const gt = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
    const le = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]);
    if (!(gt(next_out, simulation_time_old) && le(next_out, simulation_time))) return;
    res.t.push(start_datum + next_out[0] + next_out[1] / SECONDS_PER_DAY);
    const Tz = grid.fromVolSurface(st.T, zout, nout);
    for (let i = 0; i < nout; i++) res.T[i].push(Tz[i + 1]);
    res.TotalIceH.push(st.total_ice_h); res.BlackIceH.push(st.black_ice_h); res.WhiteIceH.push(st.white_ice_h);
    res.SnowH.push(st.snow_h); res.HA.push(st.ha); res.HW.push(st.hw); res.HK.push(st.hk); res.HV.push(st.hv); res.Rad0.push(st.rad0);
    next_out[1] += thinning * dt;
    if (next_out[1] >= SECONDS_PER_DAY) { next_out[1] -= SECONDS_PER_DAY; next_out[0] += 1; }
  };

  // Simulation end. Simstrat 3.0.1: end_time(2) = int(floor(end - start - end_time(1)) * 86400 + 0.5),
  // i.e. the floor is applied to the fraction of a day, which makes it always 0 => the run stops at
  // 00:00 of the last day ("Simstrat output ends 23 h early"). Reproduced unless fixEndTime is set.
  const dd = end_datum - start_datum;
  const end_time = [Math.floor(dd), 0];
  if (opts.fixEndTime) end_time[1] = Math.trunc((dd - Math.floor(dd)) * SECONDS_PER_DAY + 0.5);
  else end_time[1] = Math.trunc(Math.floor(dd - end_time[0]) * SECONDS_PER_DAY + 0.5);

  // ---- run_simulation ----
  log();
  let first = true;
  while (simulation_time[0] < end_time[0] || (simulation_time[0] === end_time[0] && simulation_time[1] < end_time[1])) {
    simulation_time_old = simulation_time.slice();
    simulation_time[1] += dt;
    if (simulation_time[1] >= SECONDS_PER_DAY) { simulation_time[0] += 1; simulation_time[1] -= SECONDS_PER_DAY; }
    datum = start_datum + simulation_time[0] + simulation_time[1] / SECONDS_PER_DAY;
    if (!cfg.UserDefinedWaterAlbedo) updateAlbedo();
    forcingUpdate(first);
    absorptionUpdate(first);
    stabilityUpdate();
    if (lateralUpdate) {
      lateralUpdate(first);
      grid.lake_level_old = grid.z_face[grid.ubnd_fce];
      advectionUpdate();
      grid.lake_level = grid.z_face[grid.ubnd_fce];
    }
    // forcing_update_coriolis
    {
      st.u_taub = Math.sqrt(drag * (st.U[1] ** 2 + st.V[1] ** 2));
      const cori = 2.0 * 7.292e-5 * Math.sin(par.lat * C.pi / 180.0);
      const ub = grid.ubnd_vol, c = Math.cos(cori * dt), s = Math.sin(cori * dt);
      for (let i = 1; i <= ub; i++) {
        const u = st.U[i];
        st.U[i] = st.U[i] * c + st.V[i] * s;
        st.V[i] = -u * s + st.V[i] * c;
      }
    }
    updateUV(st.U, st.tx);
    updateUV(st.V, st.ty);
    updateT();
    updateS();
    turbulenceUpdate();
    updateK();
    updateEps();
    if (cfg.IceModel === 1) iceUpdate();
    log();
    if (opts.debug) {
      const ub = grid.ubnd_vol, uf = grid.ubnd_fce;
      res.debug ??= [];
      res.debug.push([datum, st.total_ice_h, st.black_ice_h, st.white_ice_h, st.snow_h, st.ha, st.hw, st.hk, st.hv, st.rad0,
        st.E_Seiche, ...st.T.slice(1, ub + 1), ...st.k.slice(1, uf + 1), ...st.eps.slice(1, uf + 1), ...st.U.slice(1, ub + 1)]);
    }
    first = false;
  }
  res.final = { datum, T: Array.from(st.T.slice(1, grid.ubnd_vol + 1)), black_ice_h: st.black_ice_h,
    white_ice_h: st.white_ice_h, snow_h: st.snow_h, snow_dens: st.snow_dens, z_volume: Array.from(grid.z_volume.slice(1)) };
  return res;
}
