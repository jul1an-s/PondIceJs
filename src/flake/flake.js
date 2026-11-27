// SPDX-License-Identifier: MIT
//
// FLake, the Freshwater Lake model (Mironov 2008; Mironov et al. 2010), ported to JavaScript.
//
// Ported from the FLake Fortran 90 source (modules flake_parameters, flake_albedo_ref,
// flake_paramoptic_ref, flake (flake_driver/flake_radflux), SfcFlx and src_flake_interface_1D).
// FLake is distributed by the IGB Berlin under the MIT license (http://www.flake.igb-berlin.de/).
// Copyright (c) Dmitrii Mironov (DWD) and the FLake contributors. This port keeps the MIT license
// for this file. Validated against the FLake 1D executable shipped with FLakeR/LakeEnsemblR.
// The Fortran text was read from the FLake copy in NCAR/ccpp-physics (physics/SFC_Models/Lake/
// Flake/flake.F90, commit b332cc8; that repository is Apache-2.0, see LICENSES/), with the
// ccpp-specific changes undone so that the code is the original FLake again.
//
// Faithfulness notes
// - Every constant is the double-precision value of the Fortran parameter (they carry _ireals,
//   so 0.17 here is the double 0.17, not the single-precision literal).
// - Variable names follow the Fortran code (T_wML_p_flk -> s.T_wML_p etc.) so the two can be read
//   side by side. Temperatures are in kelvin inside the model, as in Fortran.
// - Nothing of the physics is skipped: snow over ice is part of FLake but the stand-alone driver
//   never feeds snowfall (dMsnowdt = 0), exactly like the original. See driver.js.

import { warnOnce } from '../warn.js';

// ---------------------------------------------------------------------------------------------
// MODULE flake_parameters
// ---------------------------------------------------------------------------------------------
export const P = Object.freeze({
  c_cbl_1: 0.17, c_cbl_2: 1.0,
  c_sbl_ZM_n: 0.5, c_sbl_ZM_s: 10.0, c_sbl_ZM_i: 20.0,
  c_relax_h: 0.010, c_relax_C: 0.0030,   // c_relax_h: FLake1D binary uses 0.010 (published FLake: 0.030), see README
  C_T_min: 0.5, C_T_max: Math.E - 2.0,   // FLake1D binary: 0.718282 (not 0.8 as in Mironov 2008), see README
  Phi_T_pr0_1: 40.0 / 3.0, Phi_T_pr0_2: 20.0 / 3.0,
  C_TT_1: 11.0 / 18.0, C_TT_2: 7.0 / 45.0,
  C_B1: 2.0 / 3.0, C_B2: 3.0 / 5.0, Phi_B1_pr0: 2.0,
  C_S_lin: 0.5, Phi_S_pr0_lin: 1.0,
  C_I_lin: 0.5, Phi_I_pr0_lin: 1.0, Phi_I_pr1_lin: 1.0,
  Phi_I_ast_MR: 2.0, C_I_MR: 1.0 / 12.0, H_Ice_max: 3.0,
  h_Snow_min_flk: 1.0e-5, h_Ice_min_flk: 1.0e-9, h_ML_min_flk: 1.0e-2, h_ML_max_flk: 1.0e+3,
  H_B1_min_flk: 1.0e-3, u_star_min_flk: 1.0e-6, c_small_flk: 1.0e-10,
  tpl_grav: 9.81, tpl_T_r: 277.13, tpl_T_f: 273.15, tpl_a_T: 1.6509e-05,
  tpl_rho_w_r: 1.0e+03, tpl_rho_I: 9.1e+02, tpl_rho_S_min: 1.0e+02, tpl_rho_S_max: 4.0e+02,
  tpl_Gamma_rho_S: 2.0e+02, tpl_L_f: 3.3e+05, tpl_c_w: 4.2e+03, tpl_c_I: 2.1e+03, tpl_c_S: 2.1e+03,
  tpl_kappa_w: 5.46e-01, tpl_kappa_I: 2.29, tpl_kappa_S_min: 0.2, tpl_kappa_S_max: 1.5,
  tpl_Gamma_kappa_S: 1.3,
});

// MODULE flake_albedo_ref
export const ALBEDO = Object.freeze({
  albedo_water_ref: 0.07, albedo_whiteice_ref: 0.60, albedo_blueice_ref: 0.10,
  albedo_drysnow_ref: 0.90, albedo_meltingsnow_ref: 0.10, c_albice_MR: 95.6,
});

// MODULE flake_paramoptic_ref (only the media the stand-alone interface uses)
const NBAND_MAX = 10;
function opticpar(fracs, coefs) {
  const frac = new Array(NBAND_MAX).fill(0.0);
  const ext = new Array(NBAND_MAX).fill(1.0e+10);
  fracs.forEach((f, i) => { frac[i] = f; ext[i] = coefs[i]; });
  return { nband_optic: fracs.length, frac_optic: frac, extincoef_optic: ext };
}
export const OPTIC = Object.freeze({
  water_ref: opticpar([1.0], [3.0]),
  ice_opaque: opticpar([1.0], [1.0e+07]),
  snow_opaque: opticpar([1.0], [1.0e+07]),
  make: opticpar,
});

// ---------------------------------------------------------------------------------------------
// FUNCTIONs flake_buoypar, flake_snowdensity, flake_snowheatconduct
// ---------------------------------------------------------------------------------------------
const buoypar = (T) => P.tpl_grav * P.tpl_a_T * (T - P.tpl_T_r);
function snowdensity(h_snow) {
  let r = Math.max(P.c_small_flk, 1.0 - h_snow * P.tpl_Gamma_rho_S / P.tpl_rho_w_r);
  return Math.min(P.tpl_rho_S_max, P.tpl_rho_S_min / r);
}
function snowheatconduct(h_snow) {
  const r = snowdensity(h_snow);
  return Math.min(P.tpl_kappa_S_max, P.tpl_kappa_S_min + h_snow * P.tpl_Gamma_kappa_S * r / P.tpl_rho_w_r);
}

// ---------------------------------------------------------------------------------------------
// SUBROUTINE flake_radflux: radiation fluxes at the interfaces (uses the _p_ state)
// ---------------------------------------------------------------------------------------------
function radflux(s, depth_w, albedo_water, albedo_ice, albedo_snow, op_w, op_i, op_s) {
  let bot;
  if (s.h_ice_p >= P.h_Ice_min_flk) {                       // Ice exists
    if (s.h_snow_p >= P.h_Snow_min_flk) {                   // There is snow above the ice
      s.I_snow = s.I_atm * (1.0 - albedo_snow);
      bot = 0.0;
      for (let i = 0; i < op_s.nband_optic; i++) bot += op_s.frac_optic[i] * Math.exp(-op_s.extincoef_optic[i] * s.h_snow_p);
      s.I_ice = s.I_snow * bot;
    } else {                                                // No snow above the ice
      s.I_snow = s.I_atm;
      s.I_ice = s.I_atm * (1.0 - albedo_ice);
    }
    bot = 0.0;
    for (let i = 0; i < op_i.nband_optic; i++) bot += op_i.frac_optic[i] * Math.exp(-op_i.extincoef_optic[i] * s.h_ice_p);
    s.I_w = s.I_ice * bot;
  } else {                                                  // No ice-snow cover
    s.I_snow = s.I_atm;
    s.I_ice = s.I_atm;
    s.I_w = s.I_atm * (1.0 - albedo_water);
  }
  if (s.h_ML_p >= P.h_ML_min_flk) {                         // Flux at the bottom of the mixed layer
    bot = 0.0;
    for (let i = 0; i < op_w.nband_optic; i++) bot += op_w.frac_optic[i] * Math.exp(-op_w.extincoef_optic[i] * s.h_ML_p);
    s.I_h = s.I_w * bot;
  } else {
    s.I_h = s.I_w;
  }
  bot = 0.0;                                                // Flux at the lake bottom
  for (let i = 0; i < op_w.nband_optic; i++) bot += op_w.frac_optic[i] * Math.exp(-op_w.extincoef_optic[i] * depth_w);
  s.I_bot = s.I_w * bot;
  if (s.h_ML_p >= P.h_ML_min_flk) {                         // Integral-mean flux over the mixed layer
    let m = 0.0;
    for (let i = 0; i < op_w.nband_optic; i++) m += op_w.frac_optic[i] / op_w.extincoef_optic[i] * (1.0 - Math.exp(-op_w.extincoef_optic[i] * s.h_ML_p));
    s.I_intm_0_h = s.I_w * m / s.h_ML_p;
  } else {
    s.I_intm_0_h = s.I_h;
  }
  if (s.h_ML_p <= depth_w - P.h_ML_min_flk) {               // Integral-mean flux over the thermocline
    let m = 0.0;
    for (let i = 0; i < op_w.nband_optic; i++) {
      m += op_w.frac_optic[i] / op_w.extincoef_optic[i] * (Math.exp(-op_w.extincoef_optic[i] * s.h_ML_p) - Math.exp(-op_w.extincoef_optic[i] * depth_w));
    }
    s.I_intm_h_D = s.I_w * m / (depth_w - s.h_ML_p);
  } else {
    s.I_intm_h_D = s.I_h;
  }
}

// ---------------------------------------------------------------------------------------------
// SUBROUTINE flake_driver (named flake_main in some distributions): advances the lake state
// from _p_ to _n_ by one time step. Returns T_sfc_n.
// ---------------------------------------------------------------------------------------------
function flakeMain(s, depth_w, depth_bs, T_bs, par_Coriolis, extincoef_water_typ, del_time, T_sfc_p) {
  let d_T_mnw_dt = 0.0, d_T_ice_dt = 0.0, d_T_bot_dt = 0.0, d_T_B1_dt = 0.0;
  let d_h_snow_dt = 0.0, d_h_ice_dt = 0.0, d_h_ML_dt = 0.0, d_H_B1_dt = 0.0, d_C_T_dt = 0.0;
  let flk_str_1, flk_str_2, R_H_icesnow, R_rho_c_icesnow, R_TI_icesnow, R_Tstar_icesnow;
  let Phi_I_pr0_flk, Phi_I_pr1_flk, C_I_flk, h_ice_threshold, Phi_T_pr0_flk, C_TT_flk, C_Q_flk;
  let N_T_mean, ZM_h_scale, conv_equil_h_scale, l_snow_exists;

  // Default values of the _n_ state
  s.T_snow_n = s.T_snow_p; s.T_ice_n = s.T_ice_p; s.T_wML_n = s.T_wML_p; s.T_mnw_n = s.T_mnw_p;
  s.T_bot_n = s.T_bot_p; s.T_B1_n = s.T_B1_p; s.h_snow_n = s.h_snow_p; s.h_ice_n = s.h_ice_p;
  s.h_ML_n = s.h_ML_p; s.H_B1_n = s.H_B1_p; s.C_T_n = s.C_T_p;

  // Heat flux through the ice-water interface
  if (s.h_ice_p >= P.h_Ice_min_flk) {                        // Ice exists
    if (s.h_ML_p <= P.h_ML_min_flk) {                        // Mixed-layer depth is zero, compute flux
      s.Q_w = -P.tpl_kappa_w * (s.T_bot_p - s.T_wML_p) / depth_w;
      Phi_T_pr0_flk = P.Phi_T_pr0_1 * s.C_T_p - P.Phi_T_pr0_2;
      s.Q_w = s.Q_w * Math.max(Phi_T_pr0_flk, 1.0);
    } else {
      s.Q_w = 0.0;
    }
  }
  // Q_w is kept as set by the interface when there is no ice (Fortran: ELSE branch absent)

  // A generalized heat flux scale
  s.Q_star = s.Q_w + s.I_w + s.I_h - 2.0 * s.I_intm_0_h;

  // Heat flux through the water-bottom sediment interface
  if (s.lflk_botsed_use) {
    s.Q_bot = -P.tpl_kappa_w * (s.T_B1_p - s.T_bot_p) / Math.max(s.H_B1_p, P.H_B1_min_flk) * P.Phi_B1_pr0;
  } else {
    s.Q_bot = 0.0;
  }

  // ---- Lake ice ----
  let l_ice_create = false, l_ice_meltabove = false;
  if (s.h_ice_p < P.h_Ice_min_flk) {                         // Ice does not exist
    l_ice_create = s.T_wML_p <= (P.tpl_T_f + P.c_small_flk) && s.Q_w < 0.0;
    if (l_ice_create) {                                      // Ice does not exist but should be created
      d_h_ice_dt = -s.Q_w / P.tpl_rho_I / P.tpl_L_f;
      s.h_ice_n = s.h_ice_p + d_h_ice_dt * del_time;
      s.T_ice_n = P.tpl_T_f + s.h_ice_n * s.Q_w / P.tpl_kappa_I / P.Phi_I_pr0_lin;
      d_h_snow_dt = s.dMsnowdt / P.tpl_rho_S_min;
      s.h_snow_n = s.h_snow_p + d_h_snow_dt * del_time;
      Phi_I_pr1_flk = P.Phi_I_pr1_lin + P.Phi_I_ast_MR * Math.min(1.0, s.h_ice_n / P.H_Ice_max);
      R_H_icesnow = Phi_I_pr1_flk / P.Phi_S_pr0_lin * P.tpl_kappa_I / snowheatconduct(s.h_snow_n)
        * s.h_snow_n / Math.max(s.h_ice_n, P.h_Ice_min_flk);
      s.T_snow_n = s.T_ice_n + R_H_icesnow * (s.T_ice_n - P.tpl_T_f);
    }
  } else {                                                   // Ice exists
    l_snow_exists = s.h_snow_p >= P.h_Snow_min_flk;
    if (s.T_snow_p >= (P.tpl_T_f - P.c_small_flk)) {         // T_sfc = T_f, check for melting from above
      if (l_snow_exists) {
        flk_str_1 = s.Q_snow + s.I_snow - s.I_ice;
        if (flk_str_1 >= 0.0) {
          l_ice_meltabove = true;
          d_h_snow_dt = (-flk_str_1 / P.tpl_L_f + s.dMsnowdt) / snowdensity(s.h_snow_p);
          d_h_ice_dt = -(s.I_ice - s.I_w - s.Q_w) / P.tpl_L_f / P.tpl_rho_I;
        }
      } else {
        flk_str_1 = s.Q_ice + s.I_ice - s.I_w - s.Q_w;
        if (flk_str_1 >= 0.0) {
          l_ice_meltabove = true;
          d_h_ice_dt = -flk_str_1 / P.tpl_L_f / P.tpl_rho_I;
          d_h_snow_dt = s.dMsnowdt / P.tpl_rho_S_min;
        }
      }
      if (l_ice_meltabove) {
        s.h_ice_n = s.h_ice_p + d_h_ice_dt * del_time;
        s.h_snow_n = s.h_snow_p + d_h_snow_dt * del_time;
        s.T_ice_n = P.tpl_T_f;
        s.T_snow_n = P.tpl_T_f;
      }
    }
    if (!l_ice_meltabove) {                                  // No melting from above
      d_h_snow_dt = snowdensity(s.h_snow_p);
      if (d_h_snow_dt < P.tpl_rho_S_max) {
        flk_str_1 = s.h_snow_p * P.tpl_Gamma_rho_S / P.tpl_rho_w_r;
        flk_str_1 = flk_str_1 / (1.0 - flk_str_1);
      } else {
        flk_str_1 = 0.0;
      }
      d_h_snow_dt = s.dMsnowdt / d_h_snow_dt / (1.0 + flk_str_1);
      s.h_snow_n = s.h_snow_p + d_h_snow_dt * del_time;

      Phi_I_pr0_flk = s.h_ice_p / P.H_Ice_max;
      C_I_flk = P.C_I_lin - P.C_I_MR * (1.0 + P.Phi_I_ast_MR) * Phi_I_pr0_flk;
      Phi_I_pr1_flk = P.Phi_I_pr1_lin + P.Phi_I_ast_MR * Phi_I_pr0_flk;
      Phi_I_pr0_flk = P.Phi_I_pr0_lin - Phi_I_pr0_flk;

      h_ice_threshold = Math.max(1.0, 2.0 * C_I_flk * P.tpl_c_I * (P.tpl_T_f - s.T_ice_p) / P.tpl_L_f);
      h_ice_threshold = Phi_I_pr0_flk / C_I_flk * P.tpl_kappa_I / P.tpl_rho_I / P.tpl_c_I * h_ice_threshold;
      h_ice_threshold = Math.sqrt(h_ice_threshold * del_time);
      h_ice_threshold = Math.min(0.9 * P.H_Ice_max, Math.max(h_ice_threshold, P.h_Ice_min_flk));

      if (s.h_ice_p < h_ice_threshold) {                    // Use a quasi-equilibrium ice model
        if (l_snow_exists) flk_str_1 = s.Q_snow + s.I_snow - s.I_w;
        else flk_str_1 = s.Q_ice + s.I_ice - s.I_w;
        d_h_ice_dt = -(flk_str_1 - s.Q_w) / P.tpl_L_f / P.tpl_rho_I;
        s.h_ice_n = s.h_ice_p + d_h_ice_dt * del_time;
        s.T_ice_n = P.tpl_T_f + s.h_ice_n * flk_str_1 / P.tpl_kappa_I / Phi_I_pr0_flk;
      } else {                                               // Use a complete ice model
        d_h_ice_dt = P.tpl_kappa_I * (P.tpl_T_f - s.T_ice_p) / s.h_ice_p * Phi_I_pr0_flk;
        d_h_ice_dt = (s.Q_w + d_h_ice_dt) / P.tpl_L_f / P.tpl_rho_I;
        s.h_ice_n = s.h_ice_p + d_h_ice_dt * del_time;
        R_TI_icesnow = P.tpl_c_I * (P.tpl_T_f - s.T_ice_p) / P.tpl_L_f;
        R_Tstar_icesnow = 1.0 - C_I_flk;
        if (l_snow_exists) {
          R_H_icesnow = Phi_I_pr1_flk / P.Phi_S_pr0_lin * P.tpl_kappa_I / snowheatconduct(s.h_snow_p) * s.h_snow_p / s.h_ice_p;
          R_rho_c_icesnow = snowdensity(s.h_snow_p) * P.tpl_c_S / P.tpl_rho_I / P.tpl_c_I;
          R_Tstar_icesnow = R_Tstar_icesnow * R_TI_icesnow;
          flk_str_2 = s.Q_snow + s.I_snow - s.I_w;
          flk_str_1 = C_I_flk * s.h_ice_p + (1.0 + P.C_S_lin * R_H_icesnow) * R_rho_c_icesnow * s.h_snow_p;
          d_T_ice_dt = -(1.0 - 2.0 * P.C_S_lin) * R_H_icesnow * (P.tpl_T_f - s.T_ice_p) * P.tpl_c_S * s.dMsnowdt;
        } else {
          R_Tstar_icesnow = R_Tstar_icesnow * R_TI_icesnow;
          flk_str_2 = s.Q_ice + s.I_ice - s.I_w;
          flk_str_1 = C_I_flk * s.h_ice_p;
          d_T_ice_dt = 0.0;
        }
        d_T_ice_dt = d_T_ice_dt + P.tpl_kappa_I * (P.tpl_T_f - s.T_ice_p) / s.h_ice_p * Phi_I_pr0_flk * (1.0 - R_Tstar_icesnow);
        d_T_ice_dt = d_T_ice_dt - R_Tstar_icesnow * s.Q_w;
        d_T_ice_dt = d_T_ice_dt + flk_str_2;
        d_T_ice_dt = d_T_ice_dt / P.tpl_rho_I / P.tpl_c_I;
        d_T_ice_dt = d_T_ice_dt / flk_str_1;
        s.T_ice_n = s.T_ice_p + d_T_ice_dt * del_time;
      }
      Phi_I_pr1_flk = Math.min(1.0, s.h_ice_n / P.H_Ice_max);
      Phi_I_pr1_flk = P.Phi_I_pr1_lin + P.Phi_I_ast_MR * Phi_I_pr1_flk;
      R_H_icesnow = Phi_I_pr1_flk / P.Phi_S_pr0_lin * P.tpl_kappa_I / snowheatconduct(s.h_snow_n)
        * s.h_snow_n / Math.max(s.h_ice_n, P.h_Ice_min_flk);
      s.T_snow_n = s.T_ice_n + R_H_icesnow * (s.T_ice_n - P.tpl_T_f);
    }
  }
  // Security, limit h_ice by its maximum value and the ice and snow temperatures by the freezing point
  s.h_ice_n = Math.min(s.h_ice_n, P.H_Ice_max);
  s.T_snow_n = Math.min(s.T_snow_n, P.tpl_T_f);
  s.T_ice_n = Math.min(s.T_ice_n, P.tpl_T_f);
  // Security, reset the ice and snow if negative
  if (s.h_ice_n < P.h_Ice_min_flk) {
    s.h_ice_n = 0.0; s.T_ice_n = P.tpl_T_f; s.h_snow_n = 0.0; s.T_snow_n = P.tpl_T_f;
    l_ice_create = false;
  } else if (s.h_snow_n < P.h_Snow_min_flk) {
    s.h_snow_n = 0.0; s.T_snow_n = s.T_ice_n;
  }

  // ---- Mean temperature of the water column ----
  if (l_ice_create) s.Q_w = 0.0;    // Ice has just been created, set Q_w to zero
  d_T_mnw_dt = (s.Q_w - s.Q_bot + s.I_w - s.I_bot) / P.tpl_rho_w_r / P.tpl_c_w / depth_w;
  s.T_mnw_n = s.T_mnw_p + d_T_mnw_dt * del_time;
  s.T_mnw_n = Math.max(s.T_mnw_n, P.tpl_T_f);

  // ---- Mixed-layer depth and temperature, shape factor, bottom temperature ----
  if (s.h_ice_n >= P.h_Ice_min_flk) {                        // Ice exists
    s.T_mnw_n = Math.min(s.T_mnw_n, P.tpl_T_r);
    s.T_wML_n = P.tpl_T_f;
    if (l_ice_create) {
      if (s.h_ML_p >= depth_w - P.h_ML_min_flk) {           // h_ML = D when ice is created
        s.h_ML_n = 0.0; s.C_T_n = P.C_T_min;
      } else {
        s.h_ML_n = s.h_ML_p; s.C_T_n = s.C_T_p;
      }
      s.T_bot_n = s.T_wML_n - (s.T_wML_n - s.T_mnw_n) / s.C_T_n / (1.0 - s.h_ML_n / depth_w);
    } else if (s.T_bot_p < P.tpl_T_r) {                     // Ice exists and T_bot < T_r
      s.h_ML_n = s.h_ML_p; s.C_T_n = s.C_T_p;
      s.T_bot_n = s.T_wML_n - (s.T_wML_n - s.T_mnw_n) / s.C_T_n / (1.0 - s.h_ML_n / depth_w);
    } else {                                                 // Ice exists and T_bot = T_r
      s.T_bot_n = P.tpl_T_r;
      if (s.h_ML_p >= P.c_small_flk) {
        s.C_T_n = s.C_T_p;
        s.h_ML_n = depth_w * (1.0 - (s.T_wML_n - s.T_mnw_n) / (s.T_wML_n - s.T_bot_n) / s.C_T_n);
        s.h_ML_n = Math.max(s.h_ML_n, 0.0);
      } else {
        s.h_ML_n = s.h_ML_p;
        s.C_T_n = (s.T_wML_n - s.T_mnw_n) / (s.T_wML_n - s.T_bot_n);
        s.C_T_n = Math.min(P.C_T_max, Math.max(s.C_T_n, P.C_T_min));
      }
    }
    s.T_bot_n = Math.min(s.T_bot_n, P.tpl_T_r);
  } else {                                                   // Open water
    flk_str_1 = buoypar(s.T_wML_p) * s.Q_star / P.tpl_rho_w_r / P.tpl_c_w;  // surface buoyancy flux
    if (flk_str_1 < 0.0) s.w_star_sfc = (-flk_str_1 * s.h_ML_p) ** (1.0 / 3.0);
    else s.w_star_sfc = 0.0;

    // The equilibrium depth of the CBL due to surface cooling with the volumetric heating
    conv_equil_h_scale = -s.Q_w / Math.max(s.I_w, P.c_small_flk);
    if (conv_equil_h_scale > 0.0 && conv_equil_h_scale < 1.0 && s.T_wML_p > P.tpl_T_r) {
      conv_equil_h_scale = Math.sqrt(6.0 * conv_equil_h_scale) + 2.0 * conv_equil_h_scale / (1.0 - conv_equil_h_scale);
      conv_equil_h_scale = Math.min(depth_w, conv_equil_h_scale / extincoef_water_typ);
    } else {
      conv_equil_h_scale = 0.0;
    }

    // Mean buoyancy frequency in the thermocline
    N_T_mean = buoypar(0.5 * (s.T_wML_p + s.T_bot_p)) * (s.T_wML_p - s.T_bot_p);
    if (s.h_ML_p <= depth_w - P.h_ML_min_flk) {
      const arg = N_T_mean / (depth_w - s.h_ML_p);
      if (arg < 0.0) warnOnce('flake-sqrt-neg', 'FLake: SQRT of a negative N^2 in the thermocline; Fortran gives NaN here, JS too.');
      N_T_mean = Math.sqrt(arg);
    } else {
      N_T_mean = 0.0;
    }

    // The rate of change of C_T
    d_C_T_dt = Math.max(s.w_star_sfc, s.u_star_w, P.u_star_min_flk) ** 2;
    d_C_T_dt = N_T_mean * (depth_w - s.h_ML_p) ** 2 / s.c_relax_C / d_C_T_dt;
    d_C_T_dt = (P.C_T_max - P.C_T_min) / Math.max(d_C_T_dt, P.c_small_flk);

    // Compute the shape-function coefficient C_TT and C_Q
    C_TT_flk = P.C_TT_1 * s.C_T_p - P.C_TT_2;
    C_Q_flk = 2.0 * C_TT_flk / s.C_T_p;

    if (flk_str_1 < 0.0) {                                   // Convective mixing
      s.C_T_n = s.C_T_p + d_C_T_dt * del_time;
      s.C_T_n = Math.min(P.C_T_max, Math.max(s.C_T_n, P.C_T_min));
      d_C_T_dt = (s.C_T_n - s.C_T_p) / del_time;
      if (s.h_ML_p <= depth_w - P.h_ML_min_flk) {           // Compute d_h_ML_dt
        if (s.h_ML_p <= P.h_ML_min_flk) {                    // Use a reduced entrainment equation
          d_h_ML_dt = P.c_cbl_1 / P.c_cbl_2 * Math.max(s.w_star_sfc, P.c_small_flk);
        } else {                                             // Use a complete entrainment equation
          R_H_icesnow = depth_w / s.h_ML_p;
          R_rho_c_icesnow = R_H_icesnow - 1.0;
          R_TI_icesnow = s.C_T_p / C_TT_flk;
          R_Tstar_icesnow = (R_TI_icesnow / 2.0 - 1.0) * R_rho_c_icesnow + 1.0;
          d_h_ML_dt = -s.Q_star * (R_Tstar_icesnow * (1.0 + P.c_cbl_1) - 1.0) - s.Q_bot;
          d_h_ML_dt = d_h_ML_dt / P.tpl_rho_w_r / P.tpl_c_w;
          flk_str_2 = (depth_w - s.h_ML_p) * (s.T_wML_p - s.T_bot_p) * P.C_TT_2 / C_TT_flk * d_C_T_dt;
          d_h_ML_dt = d_h_ML_dt + flk_str_2;
          flk_str_2 = s.I_bot + (R_TI_icesnow - 1.0) * s.I_h - R_TI_icesnow * s.I_intm_h_D;
          flk_str_2 = flk_str_2 + (R_TI_icesnow - 2.0) * R_rho_c_icesnow * (s.I_h - s.I_intm_0_h);
          flk_str_2 = flk_str_2 / P.tpl_rho_w_r / P.tpl_c_w;
          d_h_ML_dt = d_h_ML_dt + flk_str_2;
          flk_str_2 = -P.c_cbl_2 * R_Tstar_icesnow * s.Q_star / P.tpl_rho_w_r / P.tpl_c_w / Math.max(s.w_star_sfc, P.c_small_flk);
          flk_str_2 = flk_str_2 + s.C_T_p * (s.T_wML_p - s.T_bot_p);
          d_h_ML_dt = d_h_ML_dt / flk_str_2;
        }
        d_h_ML_dt = Math.max(d_h_ML_dt, P.c_small_flk);
        s.h_ML_n = s.h_ML_p + d_h_ML_dt * del_time;
        s.h_ML_n = Math.max(P.h_ML_min_flk, Math.min(s.h_ML_n, depth_w));
      } else {                                               // Mixing down to the lake bottom
        s.h_ML_n = depth_w;
      }
    } else {                                                 // Wind mixing
      d_h_ML_dt = Math.max(s.u_star_w, P.u_star_min_flk);   // surface friction velocity
      ZM_h_scale = (Math.abs(par_Coriolis) / P.c_sbl_ZM_n + N_T_mean / P.c_sbl_ZM_i) * d_h_ML_dt ** 2;
      ZM_h_scale = ZM_h_scale + flk_str_1 / P.c_sbl_ZM_s;
      ZM_h_scale = Math.max(ZM_h_scale, P.c_small_flk);
      ZM_h_scale = d_h_ML_dt ** 3 / ZM_h_scale;
      ZM_h_scale = Math.max(P.h_ML_min_flk, Math.min(ZM_h_scale, P.h_ML_max_flk));
      ZM_h_scale = Math.max(ZM_h_scale, conv_equil_h_scale);
      d_h_ML_dt = P.c_relax_h * d_h_ML_dt / ZM_h_scale * del_time;
      s.h_ML_n = ZM_h_scale - (ZM_h_scale - s.h_ML_p) * Math.exp(-d_h_ML_dt);
      s.h_ML_n = Math.max(P.h_ML_min_flk, Math.min(s.h_ML_n, depth_w));
      d_h_ML_dt = (s.h_ML_n - s.h_ML_p) / del_time;
      if (s.h_ML_n <= s.h_ML_p) d_C_T_dt = -d_C_T_dt;      // Mixed-layer retreat or stationary
      s.C_T_n = s.C_T_p + d_C_T_dt * del_time;
      s.C_T_n = Math.min(P.C_T_max, Math.max(s.C_T_n, P.C_T_min));
      d_C_T_dt = (s.C_T_n - s.C_T_p) / del_time;
    }

    // Compute the time-rate-of-change of the bottom temperature
    if (s.h_ML_n <= depth_w - P.h_ML_min_flk) {
      if (s.h_ML_n > s.h_ML_p) {                             // Mixed layer deepening
        R_H_icesnow = s.h_ML_p / depth_w;
        R_rho_c_icesnow = 1.0 - R_H_icesnow;
        R_TI_icesnow = 0.5 * s.C_T_p * R_rho_c_icesnow + C_TT_flk * (2.0 * R_H_icesnow - 1.0);
        R_Tstar_icesnow = (0.5 + C_TT_flk - C_Q_flk) / R_TI_icesnow;
        R_TI_icesnow = (1.0 - s.C_T_p * R_rho_c_icesnow) / R_TI_icesnow;
        d_T_bot_dt = (s.Q_w - s.Q_bot + s.I_w - s.I_bot) / P.tpl_rho_w_r / P.tpl_c_w;
        d_T_bot_dt = d_T_bot_dt - s.C_T_p * (s.T_wML_p - s.T_bot_p) * d_h_ML_dt;
        d_T_bot_dt = d_T_bot_dt * R_Tstar_icesnow / depth_w;
        flk_str_2 = s.I_intm_h_D - (1.0 - C_Q_flk) * s.I_h - C_Q_flk * s.I_bot;
        flk_str_2 = flk_str_2 * R_TI_icesnow / (depth_w - s.h_ML_p) / P.tpl_rho_w_r / P.tpl_c_w;
        d_T_bot_dt = d_T_bot_dt + flk_str_2;
        flk_str_2 = (1.0 - P.C_TT_2 * R_TI_icesnow) / s.C_T_p;
        flk_str_2 = flk_str_2 * (s.T_wML_p - s.T_bot_p) * d_C_T_dt;
        d_T_bot_dt = d_T_bot_dt + flk_str_2;
      } else {                                               // Mixed layer retreat or stationary
        d_T_bot_dt = 0.0;
      }
      s.T_bot_n = s.T_bot_p + d_T_bot_dt * del_time;
      s.T_bot_n = Math.max(s.T_bot_n, P.tpl_T_f);
      flk_str_2 = (s.T_bot_n - P.tpl_T_r) * buoypar(s.T_mnw_n);
      if (flk_str_2 < 0.0) s.T_bot_n = P.tpl_T_r;
      s.T_wML_n = s.C_T_n * (1.0 - s.h_ML_n / depth_w);
      s.T_wML_n = (s.T_mnw_n - s.T_bot_n * s.T_wML_n) / (1.0 - s.T_wML_n);
      s.T_wML_n = Math.max(s.T_wML_n, P.tpl_T_f);
    } else {                                                 // Mixing down to the lake bottom
      s.h_ML_n = depth_w; s.T_wML_n = s.T_mnw_n; s.T_bot_n = s.T_mnw_n; s.C_T_n = P.C_T_min;
    }
  }

  // ---- Bottom sediments ----
  if (s.lflk_botsed_use) {
    if (s.H_B1_p >= depth_bs - P.H_B1_min_flk) {             // No T(z) maximum (no thermal wave)
      s.H_B1_p = 0.0;
      s.T_B1_p = s.T_bot_p;
    }
    flk_str_1 = 2.0 * P.Phi_B1_pr0 / (1.0 - P.C_B1) * P.tpl_kappa_w / P.tpl_rho_w_r / P.tpl_c_w * del_time;
    h_ice_threshold = Math.sqrt(flk_str_1);
    h_ice_threshold = Math.min(0.9 * depth_bs, h_ice_threshold);
    flk_str_2 = P.C_B2 / (1.0 - P.C_B2) * (T_bs - s.T_B1_p) / (depth_bs - s.H_B1_p);
    if (s.H_B1_p < h_ice_threshold) {                        // Use an equilibrium equation
      s.H_B1_n = Math.sqrt(s.H_B1_p ** 2 + flk_str_1);
      d_H_B1_dt = (s.H_B1_n - s.H_B1_p) / del_time;
    } else {                                                 // Use a complete equation
      flk_str_1 = (s.Q_bot + s.I_bot) / s.H_B1_p / P.tpl_rho_w_r / P.tpl_c_w;
      flk_str_1 = flk_str_1 - (1.0 - P.C_B1) * (s.T_bot_n - s.T_bot_p) / del_time;
      d_H_B1_dt = (1.0 - P.C_B1) * (s.T_bot_p - s.T_B1_p) / s.H_B1_p + P.C_B1 * flk_str_2;
      d_H_B1_dt = flk_str_1 / d_H_B1_dt;
      s.H_B1_n = s.H_B1_p + d_H_B1_dt * del_time;
    }
    d_T_B1_dt = flk_str_2 * d_H_B1_dt;
    s.T_B1_n = s.T_B1_p + d_T_B1_dt * del_time;
    // Use l_snow_exists as a temporary LOGICAL variable (as in Fortran)
    l_snow_exists = s.H_B1_n >= depth_bs - P.H_B1_min_flk || s.H_B1_n < P.H_B1_min_flk
      || (s.T_bot_n - s.T_B1_n) * (T_bs - s.T_B1_n) <= 0.0;
    if (l_snow_exists) {                                     // Unphysical solution, reset
      s.H_B1_n = depth_bs;
      s.T_B1_n = T_bs;
    }
  } else {
    // NOT PORTED / NOT USED: original FLake sets H_B1 = rflk_depth_bs_ref, T_B1 = T_r here.
    warnOnce('flake-nosed', 'FLake: lflk_botsed_use = false is not used by this project; reproducing the reference-value branch.');
    s.H_B1_n = 10.0;
    s.T_B1_n = P.tpl_T_r;
  }

  // Impose the condition T_bot >= T_wML ... (inverse stratification below T_r not allowed)
  flk_str_2 = (s.T_wML_n - s.T_bot_n) * buoypar(s.T_mnw_n);
  if (flk_str_2 < 0.0) {
    s.h_ML_n = depth_w; s.T_wML_n = s.T_mnw_n; s.T_bot_n = s.T_mnw_n; s.C_T_n = P.C_T_min;
  }

  // Update the surface temperature
  if (s.h_snow_n >= P.h_Snow_min_flk) return s.T_snow_n;
  if (s.h_ice_n >= P.h_Ice_min_flk) return s.T_ice_n;
  return s.T_wML_n;
}

// ---------------------------------------------------------------------------------------------
// MODULE SfcFlx: surface fluxes of momentum, sensible and latent heat
// ---------------------------------------------------------------------------------------------
const S = Object.freeze({
  c_Karman: 0.40, Pr_neutral: 1.0, Sc_neutral: 1.0,
  c_MO_u_stab: 5.0, c_MO_t_stab: 5.0, c_MO_q_stab: 5.0,
  c_MO_u_conv: 15.0, c_MO_t_conv: 15.0, c_MO_q_conv: 15.0,
  c_MO_u_exp: 0.25, c_MO_t_exp: 0.5, c_MO_q_exp: 0.5,
  z0u_ice_rough: 1.0e-03, c_z0u_smooth: 0.1, c_z0u_rough: 1.23e-02, c_z0u_rough_L: 1.00e-01,
  c_z0u_ftch_f: 0.70, c_z0u_ftch_ex: 0.3333333,
  c_z0t_rough_1: 4.0, c_z0t_rough_2: 3.2, c_z0t_rough_3: 0.5,
  c_z0q_rough_1: 4.0, c_z0q_rough_2: 4.2, c_z0q_rough_3: 0.5,
  c_z0t_ice_b0s: 1.250, c_z0t_ice_b0t: 0.149, c_z0t_ice_b1t: -0.550,
  c_z0t_ice_b0r: 0.317, c_z0t_ice_b1r: -0.565, c_z0t_ice_b2r: -0.183,
  c_z0q_ice_b0s: 1.610, c_z0q_ice_b0t: 0.351, c_z0q_ice_b1t: -0.628,
  c_z0q_ice_b0r: 0.396, c_z0q_ice_b1r: -0.512, c_z0q_ice_b2r: -0.180,
  Re_z0s_ice_t: 2.5, Re_z0u_thresh: 0.1, c_free_conv: 0.14, c_lwrad_emis: 0.99,
  tpsf_C_StefBoltz: 5.67e-08, tpsf_R_dryair: 2.8705e+02, tpsf_R_watvap: 4.6151e+02,
  tpsf_c_a_p: 1.005e+03, tpsf_L_evap: 2.501e+06,
  tpsf_nu_u_a: 1.50e-05, tpsf_kappa_t_a: 2.20e-05, tpsf_kappa_q_a: 2.40e-05,
  P_a_ref: 1.0e+05, u_wind_min_sf: 1.0e-02, u_star_min_sf: 1.0e-04, c_accur_sf: 1.0e-07, c_small_sf: 1.0e-04,
  n_iter_max: 24,
});
const tpsf_Rd_o_Rv = S.tpsf_R_dryair / S.tpsf_R_watvap;
const tpsf_alpha_q = (1.0 - tpsf_Rd_o_Rv) / tpsf_Rd_o_Rv;
const num_1o3_sf = 1.0 / 3.0;
export const SFC = S;

// Long-wave radiation flux from the atmosphere (SfcFlx_lwradatm). Returns a NEGATIVE value
// (downward flux with the FLake sign convention); cl_low < 0 means "no low cloud data".
export function lwradatm(T_a, e_a, cl_tot, cl_low) {
  const c_lmMGO_1 = 43.057924, c_lmMGO_2 = 540.795; // unused, as in Fortran
  void c_lmMGO_1; void c_lmMGO_2;
  const nband_coef = 6;
  const corr_cl_tot = [0.70, 0.45, 0.32, 0.23, 0.18, 0.13];
  const corr_cl_low = [0.76, 0.49, 0.35, 0.26, 0.20, 0.15];
  const corr_cl_midhigh = [0.46, 0.30, 0.21, 0.15, 0.12, 0.09];
  const T_low = 253.15, del_T = 10.0;
  const c_watvap_corr_min = 0.6100, c_watvap_corr_max = 0.7320, c_watvap_corr_e = 0.0050;
  let f_wvpres_corr = c_watvap_corr_min + c_watvap_corr_e * Math.sqrt(e_a);
  f_wvpres_corr = Math.min(f_wvpres_corr, c_watvap_corr_max);
  let c_tot, c_low, c_mh;
  if (T_a < T_low) {
    c_tot = corr_cl_tot[0]; c_low = corr_cl_low[0]; c_mh = corr_cl_midhigh[0];
  } else if (T_a >= T_low + (nband_coef - 1) * del_T) {
    c_tot = corr_cl_tot[nband_coef - 1]; c_low = corr_cl_low[nband_coef - 1]; c_mh = corr_cl_midhigh[nband_coef - 1];
  } else {
    let T_corr = T_low;
    for (let i = 0; i < nband_coef - 1; i++) {
      if (T_a >= T_corr && T_a < T_corr + del_T) {
        const f = (T_a - T_corr) / del_T;
        c_low = corr_cl_low[i] + (corr_cl_low[i + 1] - corr_cl_low[i]) * f;
        c_mh = corr_cl_midhigh[i] + (corr_cl_midhigh[i + 1] - corr_cl_midhigh[i]) * f;
        c_tot = corr_cl_tot[i] + (corr_cl_tot[i + 1] - corr_cl_tot[i]) * f;
      }
      T_corr = T_corr + del_T;
    }
  }
  let f_cloud_corr;
  if (cl_low < 0.0) f_cloud_corr = 1.0 + c_tot * cl_tot * cl_tot;
  else f_cloud_corr = (1.0 + c_low * cl_low * cl_low) * (1.0 + c_mh * (cl_tot * cl_tot - cl_low * cl_low));
  return -S.c_lwrad_emis * S.tpsf_C_StefBoltz * T_a ** 4 * f_wvpres_corr * f_cloud_corr;
}

export const lwradwsfc = (T) => S.c_lwrad_emis * S.tpsf_C_StefBoltz * T ** 4;
export const rhoair = (T, q, Pa) => Pa / S.tpsf_R_dryair / T / (1.0 + (1.0 / tpsf_Rd_o_Rv - 1.0) * q);
export const spechum = (wvpres, Pa) => tpsf_Rd_o_Rv * wvpres / (Pa - (1.0 - tpsf_Rd_o_Rv) * wvpres);
export function satwvpres(T, h_ice) {
  const b1 = 610.780, b3 = 273.160, b2w = 17.26938820, b2i = 21.87455840, b4w = 35.860, b4i = 7.660;
  if (h_ice < P.h_Ice_min_flk) return b1 * Math.exp(b2w * (T - b3) / (T - b4w));
  return b1 * Math.exp(b2i * (T - b3) / (T - b4i));
}

// SUBROUTINE SfcFlx_roughness: returns {c_z0u_fetch, u_star_thresh, z0u, z0t, z0q}
function roughness(fetch, U_a, u_star, h_ice) {
  let c_z0u_fetch, u_star_thresh, z0u, z0t, z0q, Re_s;
  if (h_ice < P.h_Ice_min_flk) {                             // Water surface
    c_z0u_fetch = Math.max(U_a, S.u_wind_min_sf) ** 2 / P.tpl_grav / fetch;
    c_z0u_fetch = S.c_z0u_rough + S.c_z0u_ftch_f * c_z0u_fetch ** S.c_z0u_ftch_ex;
    c_z0u_fetch = Math.min(c_z0u_fetch, S.c_z0u_rough_L);
    u_star_thresh = (S.c_z0u_smooth / c_z0u_fetch * P.tpl_grav * S.tpsf_nu_u_a) ** num_1o3_sf;
    Re_s = u_star ** 3 / S.tpsf_nu_u_a / P.tpl_grav;
    const Re_s_thresh = S.c_z0u_smooth / c_z0u_fetch;
    if (Re_s <= Re_s_thresh) z0u = S.c_z0u_smooth * S.tpsf_nu_u_a / u_star;    // Smooth flow
    else z0u = c_z0u_fetch * u_star * u_star / P.tpl_grav;                         // Rough flow
    z0q = c_z0u_fetch * Math.max(Re_s, Re_s_thresh);
    z0t = S.c_z0t_rough_1 * z0q ** S.c_z0t_rough_3 - S.c_z0t_rough_2;
    z0q = S.c_z0q_rough_1 * z0q ** S.c_z0q_rough_3 - S.c_z0q_rough_2;
    z0t = z0u * Math.exp(-S.c_Karman / S.Pr_neutral * z0t);
    z0q = z0u * Math.exp(-S.c_Karman / S.Sc_neutral * z0q);
  } else {                                                   // Ice surface
    c_z0u_fetch = S.c_z0u_rough;
    u_star_thresh = S.c_z0u_smooth * S.tpsf_nu_u_a / S.z0u_ice_rough;
    z0u = Math.max(S.z0u_ice_rough, S.c_z0u_smooth * S.tpsf_nu_u_a / u_star);
    Re_s = Math.max(u_star * z0u / S.tpsf_nu_u_a, S.c_accur_sf);
    if (Re_s <= S.Re_z0s_ice_t) {                           // Aerodynamically smooth
      z0t = S.c_z0t_ice_b0t + S.c_z0t_ice_b1t * Math.log(Re_s);
      z0t = Math.min(z0t, S.c_z0t_ice_b0s);
      z0q = S.c_z0q_ice_b0t + S.c_z0q_ice_b1t * Math.log(Re_s);
      z0q = Math.min(z0q, S.c_z0q_ice_b0s);
    } else {                                                 // Aerodynamically rough
      z0t = S.c_z0t_ice_b0r + S.c_z0t_ice_b1r * Math.log(Re_s) + S.c_z0t_ice_b2r * Math.log(Re_s) ** 2;
      z0q = S.c_z0q_ice_b0r + S.c_z0q_ice_b1r * Math.log(Re_s) + S.c_z0q_ice_b2r * Math.log(Re_s) ** 2;
    }
    z0t = z0u * Math.exp(z0t);
    z0q = z0u * Math.exp(z0q);
  }
  return { c_z0u_fetch, u_star_thresh, z0u, z0t, z0q };
}

// SUBROUTINE SfcFlx_momsenlat. Fluxes are positive upward (away from the surface), as in Fortran.
export function momsenlat(height_u, height_tq, fetch, U_a, T_a, q_a, T_s, P_a, h_ice) {
  const wvpres_s = satwvpres(T_s, h_ice);
  const q_s = spechum(wvpres_s, P_a);
  const rho_a = rhoair(T_s, q_s, P_a);

  // Molecular fluxes
  const Q_mom_mol = -S.tpsf_nu_u_a * U_a / height_u;
  const Q_sen_mol = -S.tpsf_kappa_t_a * (T_a - T_s) / height_tq;
  const Q_lat_mol = -S.tpsf_kappa_q_a * (q_a - q_s) / height_tq;

  // Free convection
  let par_conv_visc = (T_s - T_a) / T_s * Math.sqrt(S.tpsf_kappa_t_a) + (q_s - q_a) * tpsf_alpha_q * Math.sqrt(S.tpsf_kappa_q_a);
  let l_conv_visc, Q_sen_con, Q_lat_con;
  if (par_conv_visc > 0.0) {
    l_conv_visc = true;
    par_conv_visc = (par_conv_visc * P.tpl_grav / S.tpsf_nu_u_a) ** num_1o3_sf;
    Q_sen_con = S.c_free_conv * Math.sqrt(S.tpsf_kappa_t_a) * par_conv_visc;
    Q_sen_con = Q_sen_con * (T_s - T_a);
    Q_lat_con = S.c_free_conv * Math.sqrt(S.tpsf_kappa_q_a) * par_conv_visc;
    Q_lat_con = Q_lat_con * (q_s - q_a);
  } else {
    l_conv_visc = false; Q_sen_con = 0.0; Q_lat_con = 0.0;
  }
  const Q_mom_con = 0.0;

  // Turbulent fluxes
  const R_z = height_tq / height_u;
  const Ri_cr = S.c_MO_t_stab / S.c_MO_u_stab ** 2 * R_z;
  let Ri = P.tpl_grav * ((T_a - T_s) / T_s + tpsf_alpha_q * (q_a - q_s)) / Math.max(U_a, S.u_wind_min_sf) ** 2;
  Ri = Ri * height_u / S.Pr_neutral;

  let u_star_st, Q_mom_tur, Q_sen_tur, Q_lat_tur;
  if (U_a < S.u_wind_min_sf || Ri > Ri_cr - S.c_small_sf) {  // Laminar flow
    u_star_st = 0.0; Q_mom_tur = 0.0; Q_sen_tur = 0.0; Q_lat_tur = 0.0;
  } else {                                                    // Turbulent flow
    let ZoL, n_iter, Delta, u_star_previter, Fun, Fun_prime, psi_u = 0.0, psi_t, psi_q;
    if (Ri >= 0.0) {                                          // Stable stratification
      ZoL = Math.sqrt(1.0 - 4.0 * (S.c_MO_u_stab - R_z * S.c_MO_t_stab) * Ri);
      ZoL = ZoL - 1.0 + 2.0 * S.c_MO_u_stab * Ri;
      ZoL = ZoL / 2.0 / S.c_MO_u_stab / S.c_MO_u_stab / (Ri_cr - Ri);
    } else {                                                  // Convection
      n_iter = 0; Delta = 1.0;
      u_star_previter = Ri * Math.max(1.0, Math.sqrt(R_z * S.c_MO_t_conv / S.c_MO_u_conv));
      while (Delta > S.c_accur_sf && n_iter < S.n_iter_max) {
        Fun = u_star_previter ** 2 * (S.c_MO_u_conv * u_star_previter - 1.0) + Ri ** 2 * (1.0 - R_z * S.c_MO_t_conv * u_star_previter);
        Fun_prime = 3.0 * S.c_MO_u_conv * u_star_previter ** 2 - 2.0 * u_star_previter - R_z * S.c_MO_t_conv * Ri ** 2;
        ZoL = u_star_previter - Fun / Fun_prime;
        Delta = Math.abs(ZoL - u_star_previter) / Math.max(S.c_accur_sf, Math.abs(ZoL + u_star_previter));
        u_star_previter = ZoL;
        n_iter = n_iter + 1;
      }
    }

    // Compute fetch-dependent Charnock parameter, use "u_star_min_sf"
    let r = roughness(fetch, U_a, S.u_star_min_sf, h_ice);
    let u_star_thresh = r.u_star_thresh;
    u_star_st = u_star_thresh;                               // Threshold value of friction velocity
    r = roughness(fetch, U_a, u_star_st, h_ice);
    u_star_thresh = r.u_star_thresh;
    let z0u_sf = r.z0u, z0t_sf = r.z0t, z0q_sf = r.z0q;
    // Threshold value of wind speed
    if (ZoL > 0.0) {
      psi_u = S.c_MO_u_stab * ZoL * (1.0 - Math.min(z0u_sf / height_u, 1.0));
    } else {
      psi_t = (1.0 - S.c_MO_u_conv * ZoL) ** S.c_MO_u_exp;
      psi_q = (1.0 - S.c_MO_u_conv * ZoL * Math.min(z0u_sf / height_u, 1.0)) ** S.c_MO_u_exp;
      psi_u = 2.0 * (Math.atan(psi_t) - Math.atan(psi_q)) + 2.0 * Math.log((1.0 + psi_q) / (1.0 + psi_t))
        + Math.log((1.0 + psi_q * psi_q) / (1.0 + psi_t * psi_t));
    }
    const U_a_thresh = u_star_thresh / S.c_Karman * (Math.log(height_u / z0u_sf) + psi_u);

    // Compute friction velocity
    n_iter = 0; Delta = 1.0; u_star_previter = u_star_thresh;
    if (U_a <= U_a_thresh) {                                 // Smooth surface
      while (Delta > S.c_accur_sf && n_iter < S.n_iter_max) {
        r = roughness(fetch, U_a, Math.min(u_star_thresh, u_star_previter), h_ice);
        u_star_thresh = r.u_star_thresh; z0u_sf = r.z0u; z0t_sf = r.z0t; z0q_sf = r.z0q;
        if (ZoL >= 0.0) {
          psi_u = S.c_MO_u_stab * ZoL * (1.0 - Math.min(z0u_sf / height_u, 1.0));
          Fun = Math.log(height_u / z0u_sf) + psi_u;
          Fun_prime = (Fun + 1.0 + S.c_MO_u_stab * ZoL * Math.min(z0u_sf / height_u, 1.0)) / S.c_Karman;
          Fun = Fun * u_star_previter / S.c_Karman - U_a;
        } else {
          psi_t = (1.0 - S.c_MO_u_conv * ZoL) ** S.c_MO_u_exp;
          psi_q = (1.0 - S.c_MO_u_conv * ZoL * Math.min(z0u_sf / height_u, 1.0)) ** S.c_MO_u_exp;
          psi_u = 2.0 * (Math.atan(psi_t) - Math.atan(psi_q)) + 2.0 * Math.log((1.0 + psi_q) / (1.0 + psi_t))
            + Math.log((1.0 + psi_q * psi_q) / (1.0 + psi_t * psi_t));
          Fun = Math.log(height_u / z0u_sf) + psi_u;
          Fun_prime = (Fun + 1.0 / psi_q) / S.c_Karman;
          Fun = Fun * u_star_previter / S.c_Karman - U_a;
        }
        u_star_st = u_star_previter - Fun / Fun_prime;
        Delta = Math.abs((u_star_st - u_star_previter) / (u_star_st + u_star_previter));
        u_star_previter = u_star_st;
        n_iter = n_iter + 1;
      }
    } else {                                                 // Rough surface
      while (Delta > S.c_accur_sf && n_iter < S.n_iter_max) {
        r = roughness(fetch, U_a, Math.max(u_star_thresh, u_star_previter), h_ice);
        u_star_thresh = r.u_star_thresh; z0u_sf = r.z0u; z0t_sf = r.z0t; z0q_sf = r.z0q;
        if (ZoL >= 0.0) {
          psi_u = S.c_MO_u_stab * ZoL * (1.0 - Math.min(z0u_sf / height_u, 1.0));
          Fun = Math.log(height_u / z0u_sf) + psi_u;
          Fun_prime = (Fun - 2.0 - 2.0 * S.c_MO_u_stab * ZoL * Math.min(z0u_sf / height_u, 1.0)) / S.c_Karman;
          Fun = Fun * u_star_previter / S.c_Karman - U_a;
        } else {
          psi_t = (1.0 - S.c_MO_u_conv * ZoL) ** S.c_MO_u_exp;
          psi_q = (1.0 - S.c_MO_u_conv * ZoL * Math.min(z0u_sf / height_u, 1.0)) ** S.c_MO_u_exp;
          psi_u = 2.0 * (Math.atan(psi_t) - Math.atan(psi_q)) + 2.0 * Math.log((1.0 + psi_q) / (1.0 + psi_t))
            + Math.log((1.0 + psi_q * psi_q) / (1.0 + psi_t * psi_t));
          Fun = Math.log(height_u / z0u_sf) + psi_u;
          Fun_prime = (Fun - 2.0 / psi_q) / S.c_Karman;
          Fun = Fun * u_star_previter / S.c_Karman - U_a;
        }
        if (h_ice >= P.h_Ice_min_flk) {                      // No iteration is required for rough flow over ice
          u_star_st = S.c_Karman * U_a / Math.max(S.c_small_sf, Math.log(height_u / z0u_sf) + psi_u);
          u_star_previter = u_star_st;
        } else {                                             // Iterate in case of open water
          u_star_st = u_star_previter - Fun / Fun_prime;
        }
        Delta = Math.abs((u_star_st - u_star_previter) / (u_star_st + u_star_previter));
        u_star_previter = u_star_st;
        n_iter = n_iter + 1;
      }
    }

    // Momentum flux
    Q_mom_tur = -u_star_st * u_star_st;

    // Roughness lengths and the MO stability functions for scalars
    r = roughness(fetch, U_a, u_star_st, h_ice);
    z0u_sf = r.z0u; z0t_sf = r.z0t; z0q_sf = r.z0q;
    if (ZoL >= 0.0) {
      psi_t = S.c_MO_t_stab * R_z * ZoL * (1.0 - Math.min(z0t_sf / height_tq, 1.0));
      psi_q = S.c_MO_q_stab * R_z * ZoL * (1.0 - Math.min(z0q_sf / height_tq, 1.0));
    } else {
      psi_u = (1.0 - S.c_MO_t_conv * R_z * ZoL) ** S.c_MO_t_exp;
      psi_t = (1.0 - S.c_MO_t_conv * R_z * ZoL * Math.min(z0t_sf / height_tq, 1.0)) ** S.c_MO_t_exp;
      psi_t = 2.0 * Math.log((1.0 + psi_t) / (1.0 + psi_u));
      psi_u = (1.0 - S.c_MO_q_conv * R_z * ZoL) ** S.c_MO_q_exp;
      psi_q = (1.0 - S.c_MO_q_conv * R_z * ZoL * Math.min(z0q_sf / height_tq, 1.0)) ** S.c_MO_q_exp;
      psi_q = 2.0 * Math.log((1.0 + psi_q) / (1.0 + psi_u));
    }
    Q_sen_tur = -(T_a - T_s) * u_star_st * S.c_Karman / S.Pr_neutral / Math.max(S.c_small_sf, Math.log(height_tq / z0t_sf) + psi_t);
    Q_lat_tur = -(q_a - q_s) * u_star_st * S.c_Karman / S.Sc_neutral / Math.max(S.c_small_sf, Math.log(height_tq / z0q_sf) + psi_q);
  }

  // Decide between turbulent, molecular and convective fluxes
  let Q_momentum = Math.min(Q_mom_tur, Q_mom_mol, Q_mom_con);   // Momentum flux is negative
  let Q_sensible, Q_latent;
  if (l_conv_visc) {                                          // Convection, take fluxes that are maximal in magnitude
    Q_sensible = Math.abs(Q_sen_tur) >= Math.abs(Q_sen_con) ? Q_sen_tur : Q_sen_con;
    if (Math.abs(Q_sensible) < Math.abs(Q_sen_mol)) Q_sensible = Q_sen_mol;
    Q_latent = Math.abs(Q_lat_tur) >= Math.abs(Q_lat_con) ? Q_lat_tur : Q_lat_con;
    if (Math.abs(Q_latent) < Math.abs(Q_lat_mol)) Q_latent = Q_lat_mol;
  } else {                                                    // Stable or neutral stratification
    Q_sensible = Math.abs(Q_sen_tur) >= Math.abs(Q_sen_mol) ? Q_sen_tur : Q_sen_mol;
    Q_latent = Math.abs(Q_lat_tur) >= Math.abs(Q_lat_mol) ? Q_lat_tur : Q_lat_mol;
  }

  // Dimensional fluxes
  Q_momentum = Q_momentum * rho_a;
  Q_sensible = Q_sensible * rho_a * S.tpsf_c_a_p;
  const Q_watvap = Q_latent * rho_a;
  Q_latent = S.tpsf_L_evap;
  if (h_ice >= P.h_Ice_min_flk) Q_latent = Q_latent + P.tpl_L_f;  // Add latent heat of fusion over ice
  Q_latent = Q_watvap * Q_latent;

  return { Q_momentum, Q_sensible, Q_latent, Q_watvap, u_star_a: u_star_st };
}

// ---------------------------------------------------------------------------------------------
// SUBROUTINE flake_interface (src_flake_interface_1D.f90): one time step, from _in to _out.
// `st` holds the prognostic state (_p_ on entry, _n_ on exit). Returns the diagnostics of the step.
// ---------------------------------------------------------------------------------------------
export function flakeInterface(st, f, lake, del_time) {
  // st: prognostic state {T_snow, T_ice, T_mnw, T_wML, T_bot, T_B1, C_T, h_snow, h_ice, h_ML, H_B1, T_sfc}
  // f:  forcing {dMsnowdt, I_atm, Q_atm_lw, height_u, height_tq, U_a, T_a, q_a, P_a}
  // lake: {depth_w, fetch, depth_bs, T_bs, par_Coriolis, opticpar_water, c_relax_C}
  const s = {
    T_snow_p: st.T_snow, T_ice_p: st.T_ice, T_mnw_p: st.T_mnw, T_wML_p: st.T_wML, T_bot_p: st.T_bot,
    T_B1_p: st.T_B1, C_T_p: st.C_T, h_snow_p: st.h_snow, h_ice_p: st.h_ice, h_ML_p: st.h_ML, H_B1_p: st.H_B1,
    lflk_botsed_use: true, c_relax_C: lake.c_relax_C ?? P.c_relax_C,
    dMsnowdt: f.dMsnowdt, I_atm: f.I_atm,
  };
  const T_sfc_p = st.T_sfc;

  // Set albedos of the lake water, lake ice and snow
  const albedo_water = ALBEDO.albedo_water_ref;
  // Use the empirical formulation proposed by Mironov and Ritter (2004) for GME
  let albedo_ice = Math.exp(-ALBEDO.c_albice_MR * (P.tpl_T_f - T_sfc_p) / P.tpl_T_f);
  albedo_ice = ALBEDO.albedo_whiteice_ref * (1.0 - albedo_ice) + ALBEDO.albedo_blueice_ref * albedo_ice;
  const albedo_snow = albedo_ice;   // Snow is not considered

  // Set optical characteristics of the lake water, lake ice and snow
  const op_w = lake.opticpar_water;
  const op_i = OPTIC.ice_opaque;    // Opaque ice
  const op_s = OPTIC.snow_opaque;   // Opaque snow

  radflux(s, lake.depth_w, albedo_water, albedo_ice, albedo_snow, op_w, op_i, op_s);

  // Long-wave radiation fluxes (positive downward)
  s.Q_w = f.Q_atm_lw;                               // Radiation of the atmosphere
  const Q_lww = -lwradwsfc(T_sfc_p);
  s.Q_w = s.Q_w + Q_lww;                            // Radiation of the surface (notice the sign)

  // Fluxes of momentum and of sensible and latent heat (positive upward)
  const fl = momsenlat(f.height_u, f.height_tq, lake.fetch, f.U_a, f.T_a, f.q_a, T_sfc_p, f.P_a, s.h_ice_p);
  s.u_star_w = Math.sqrt(-fl.Q_momentum / P.tpl_rho_w_r);   // friction velocity in the surface layer of water
  s.Q_w = s.Q_w - fl.Q_sensible - fl.Q_latent;      // Add sensible and latent heat fluxes (notice the signs)
  // FLake1D inflow extension (Qinflow.f90, IGB; reconstructed from the binary's machine code): the heat
  // carried by the inflow is added to the surface flux, Q = rho_w c_w QS (T_in - T_sfc_p), where QS is
  // the inflow per lake area [m/s] and T_in is converted with the single-precision 273.15 of the
  // Fortran literal. Under ice this heat goes into the ice (or snow) surface flux, as in the binary.
  if (f.inflow) s.Q_w = s.Q_w + (4200000.0 * ((273.1499938964844 + f.inflow.T) - T_sfc_p)) * f.inflow.qs;

  // Heat flux through the air-snow, air-ice or air-water interface
  if (s.h_ice_p >= P.h_Ice_min_flk) {
    if (s.h_snow_p >= P.h_Snow_min_flk) { s.Q_snow = s.Q_w; s.Q_ice = 0.0; s.Q_w = 0.0; }
    else { s.Q_snow = 0.0; s.Q_ice = s.Q_w; s.Q_w = 0.0; }
  } else {
    s.Q_snow = 0.0; s.Q_ice = 0.0;
  }
  s.w_star_sfc = 0.0;
  const Qw_atm = s.Q_w;

  const T_sfc_n = flakeMain(s, lake.depth_w, lake.depth_bs, lake.T_bs, lake.par_Coriolis,
    op_w.extincoef_optic[0], del_time, T_sfc_p);

  st.T_snow = s.T_snow_n; st.T_ice = s.T_ice_n; st.T_mnw = s.T_mnw_n; st.T_wML = s.T_wML_n;
  st.T_bot = s.T_bot_n; st.T_B1 = s.T_B1_n; st.C_T = s.C_T_n; st.h_snow = s.h_snow_n;
  st.h_ice = s.h_ice_n; st.h_ML = s.h_ML_n; st.H_B1 = s.H_B1_n; st.T_sfc = T_sfc_n;

  return {
    Q_sensible: fl.Q_sensible, Q_latent: fl.Q_latent, Q_momentum: fl.Q_momentum, u_star_a: fl.u_star_a,
    u_star_w: s.u_star_w, w_star_sfc: s.w_star_sfc, Q_w: Qw_atm, Q_w_after: s.Q_w, Q_lww,
    I_w: s.I_w, Q_bot: s.Q_bot, Q_ice: s.Q_ice, Q_snow: s.Q_snow,
  };
}
