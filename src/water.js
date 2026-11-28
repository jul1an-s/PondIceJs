// SPDX-License-Identifier: GPL-3.0-or-later
//
// Modelled water temperature at a depth below the water surface, to compare with measurements.
//  - Simstrat: its output profile, linear between the output depths.
//  - FLake: its two-layer self-similar profile (Mironov 2008). The mixed layer (depth h_ML; 0 under ice)
//    has the temperature T_wML (output "Ts", 0 C under ice); below it, down to the depth D,
//        T(z) = T_wML - (T_wML - T_bot) * Phi_T(zeta),   zeta = (z - h_ML) / (D - h_ML)
//    with the shape function Phi_T(zeta) of the shape factor C_T. Phi_T(0) = 0, Phi_T(1) = 1, its slope
//    at 0 is 40/3 C_T - 20/3 (Phi_T_pr0 in flake.js) and its mean over 0..1 is C_T, so the depth mean of
//    the profile is FLake's own mean temperature T_mnw (checked in test/validate.mjs).

/** FLake's temperature shape function Phi_T(zeta) for the shape factor C_T. */
export function flakeShape(zeta, C_T) {
  const z = Math.min(1, Math.max(0, zeta));
  return (40 / 3 * C_T - 20 / 3) * z + (18 - 30 * C_T) * z ** 2 + (20 * C_T - 12) * z ** 3 + (5 / 3 - 10 / 3 * C_T) * z ** 4;
}

/** FLake temperature [degC] at depth z [m] from T_wML, T_bot [degC], h_ML [m], C_T and the depth D [m]. */
export function flakeAt(z, T_wML, T_bot, h_ML, C_T, D) {
  if (z <= h_ML || D - h_ML <= 1e-6) return T_wML;
  return T_wML - (T_wML - T_bot) * flakeShape((z - h_ML) / (D - h_ML), C_T);
}

/** Linear interpolation in a profile given at depths (ascending); null outside or where values are missing. */
function profileAt(depths, values, z) {
  let below = -1;
  for (let j = 0; j < depths.length; j++) {
    if (!Number.isFinite(depths[j]) || values[j] === null || !Number.isFinite(values[j])) continue;
    if (depths[j] <= z) below = j;
    else {
      if (below < 0) return depths[j] - z < 1e-9 ? values[j] : null;
      const f = (z - depths[below]) / (depths[j] - depths[below]);
      return values[below] + f * (values[j] - values[below]);
    }
  }
  return below >= 0 && z - depths[below] < 1e-9 ? values[below] : null;
}

/**
 * Water temperature [degC] of both models at depth z [m] for every hour of a runPond() result.
 * @returns {{FLake: (number|null)[], Simstrat: (number|null)[]}}
 */
export function waterAt(res, z) {
  const { flake: f, simstrat: s } = res;
  const D = res.inputs.flake.cfg.depth_w;
  const n = res.time.length;
  const FLake = new Array(n).fill(null), Simstrat = new Array(n).fill(null);
  for (let k = 0; k < n; k++) {
    if (f.Ts[k] !== null && f.Tb[k] !== null && f.hML[k] !== null && z <= D + 1e-9) {
      FLake[k] = flakeAt(z, f.Ts[k], f.Tb[k], f.hML[k], f.CT[k], D);
    }
    Simstrat[k] = profileAt(s.depths, s.T.map((col) => col[k]), z);
  }
  return { FLake, Simstrat };
}
