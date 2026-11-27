// SPDX-License-Identifier: MIT
//
// Stand-alone FLake driver: the JavaScript counterpart of the "FLake1D" executable that FLakeR /
// LakeEnsemblR run (IGB Berlin distribution, downloaded 2019-10-25, with the Qinflow extension).
//
// The FLake1D source is not public in a form this port could read, so the driver was rebuilt
// from the FLake interface routine and then checked line by line against the binary's output
// (every column of output.dat). What it does per time step, as the binary does:
//   * reads one meteo record: I_atm [W/m2], T_a [degC], e_a [hPa], U_a [m/s], cloud [0-1]
//   * converts T_a to K, computes q_a from e_a and P_a, and the atmospheric long-wave flux from
//     cloud cover with SfcFlx_lwradatm (the binary ignores any measured long-wave input)
//   * calls flake_interface once, with no snowfall (dMsnowdt = 0: FLake1D has no snow input)
//
// Inflow (FLake1D's Qinflow extension, &inflow with Qfromfile = .true.): cfg.inflow = {qs: [m/s],
// T: [degC]}, one row per time step (inflow per lake surface area and inflow temperature). Like the
// binary, step k uses qs[k] but T[k + 1] (Qinflow.f90 advances its row counter between the two
// reads), and the last row is repeated at the end. The constant-inflow modes of the namelist
// (Qfromfile = .false. with QS, DTinflow, DTfixed) are NOT PORTED.
// Snowfall (an option the original never used): cfg.snowfall = [kg m-2 s-1 water equivalent per
// step] feeds FLake's own snow-on-ice module through dMsnowdt. Off (0) in FLake1D.

import { flakeInterface, lwradatm, spechum, OPTIC, P } from './flake.js';
import { notPorted } from '../warn.js';

// Defaults of the FLake1D driver as identified against the binary.
export const DRIVER_DEFAULTS = Object.freeze({
  P_a: 1.0e+05,          // surface pressure [Pa]: FLake1D has no pressure input, it uses P_a_ref
  omega: 7.29e-05,       // Earth's angular velocity used for the Coriolis parameter [1/s]
});

/**
 * Run FLake over a forcing series.
 * @param {object} cfg
 *   cfg.del_time        time step [s]
 *   cfg.T_wML_in, cfg.T_bot_in [degC], cfg.h_ML_in [m]  initial state (FLake1D &SIMULATION_PARAMS)
 *   cfg.depth_w, cfg.fetch, cfg.depth_bs, cfg.T_bs [degC], cfg.latitude, cfg.c_relax_C  (&LAKE_PARAMS)
 *   cfg.z_wind, cfg.z_Taqa                               (&METEO)
 *   cfg.optic {nband, frac:[], extincoef:[]}             (&TRANSPARENCY)
 *   cfg.inflow (optional; anything truthy is not supported)
 * @param {object} met  arrays of equal length: I_atm, T_a [degC], e_a [hPa], U_a, cloud
 * @returns {object}    hourly series, one row per record, like FLake1D's output.dat:
 *   row k holds the state at the START of step k+1 (row 0 = initial state) and the fluxes
 *   computed during step k+1; plus `final`, the state after the last step.
 */
export function runFLake(cfg, met, opts = {}) {
  const o = { ...DRIVER_DEFAULTS, ...opts };
  const inflow = cfg.inflow;
  if (inflow && !(Array.isArray(inflow.qs) || ArrayBuffer.isView(inflow.qs))) notPorted('FLake1D constant inflow modes (QS / DTinflow / DTfixed in &inflow)');
  const nIn = inflow ? inflow.qs.length : 0;
  if (inflow && nIn < 1) throw new Error('FLake inflow: no rows');
  const n = met.T_a.length;
  const Tf = P.tpl_T_f;
  const optic = cfg.optic ?? { nband: 1, frac: [1.0], extincoef: [3.0] };
  const lake = {
    depth_w: cfg.depth_w, fetch: cfg.fetch, depth_bs: cfg.depth_bs, T_bs: cfg.T_bs + Tf,
    par_Coriolis: 2.0 * o.omega * Math.sin(cfg.latitude * Math.PI / 180.0),
    opticpar_water: OPTIC.make(optic.frac.slice(0, optic.nband), optic.extincoef.slice(0, optic.nband)),
    c_relax_C: cfg.c_relax_C ?? P.c_relax_C,
  };

  // Initial state, as FLake1D sets it up
  const C_T0 = P.C_T_min;
  const T_wML0 = cfg.T_wML_in + Tf, T_bot0 = cfg.T_bot_in + Tf, h_ML0 = cfg.h_ML_in;
  const st = {
    T_snow: Tf, T_ice: Tf, T_wML: T_wML0, T_bot: T_bot0, h_ML: h_ML0, C_T: C_T0,
    T_mnw: T_wML0 - C_T0 * (1.0 - h_ML0 / cfg.depth_w) * (T_wML0 - T_bot0),
    h_snow: 0.0, h_ice: 0.0, H_B1: cfg.depth_bs, T_B1: cfg.T_bs + Tf, T_sfc: T_wML0,
  };

  const cols = ['Ts', 'Tm', 'Tb', 'ufr_a', 'ufr_w', 'Wconv', 'Qw', 'Q_se', 'Q_la', 'I_w', 'Q_lww', 'h_ML', 'C_T',
    'H_B1', 'T_B1', 'Qbot', 'H_ice', 'H_snow', 'T_ice', 'T_snow', 'T_sfc'];
  const out = Object.fromEntries(cols.map((c) => [c, new Float64Array(n)]));

  for (let i = 0; i < n; i++) {
    const T_a = met.T_a[i] + Tf;
    const e_a = met.e_a[i] * 100.0;                      // hPa -> Pa
    const f = {
      dMsnowdt: cfg.snowfall ? cfg.snowfall[i] : 0.0,
      I_atm: met.I_atm[i],
      Q_atm_lw: -lwradatm(T_a, e_a, met.cloud[i], met.cloud[i]),   // FLake1D: all cloud counted as low cloud
      height_u: cfg.z_wind, height_tq: cfg.z_Taqa,
      U_a: met.U_a[i], T_a, q_a: spechum(e_a, o.P_a), P_a: o.P_a,
      inflow: nIn ? { qs: inflow.qs[Math.min(i, nIn - 1)], T: inflow.T[Math.min(i + 1, nIn - 1)] } : null,
    };
    // state at the start of the step (what output.dat prints)
    // output.dat 'Ts' is the mixed-layer temperature (0 C under ice), not the ice surface temperature
    out.Ts[i] = st.T_wML - Tf; out.T_sfc[i] = st.T_sfc - Tf; out.Tm[i] = st.T_mnw - Tf; out.Tb[i] = st.T_bot - Tf;
    out.h_ML[i] = st.h_ML; out.C_T[i] = st.C_T; out.H_B1[i] = st.H_B1; out.T_B1[i] = st.T_B1 - Tf;
    out.H_ice[i] = st.h_ice; out.H_snow[i] = st.h_snow; out.T_ice[i] = st.T_ice - Tf; out.T_snow[i] = st.T_snow - Tf;

    const d = flakeInterface(st, f, lake, cfg.del_time);

    out.ufr_a[i] = d.u_star_a; out.ufr_w[i] = d.u_star_w; out.Wconv[i] = d.w_star_sfc; out.Qw[i] = d.Q_w_after;   // like output.dat: Q_w after flake_driver (ice-water flux under ice)
    out.Q_se[i] = -d.Q_sensible; out.Q_la[i] = -d.Q_latent; out.I_w[i] = d.I_w;
    out.Q_lww[i] = d.Q_lww; out.Qbot[i] = d.Q_bot;
  }
  const final = { ...st };
  return { ...out, n, final };
}
