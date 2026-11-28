// SPDX-License-Identifier: GPL-3.0-or-later
//
// The whole original pipeline (run.sh) in the browser: Open-Meteo hourly data -> prep_inputs.py
// -> LakeEnsemblR -> FLake + Simstrat -> hourly results. Everything runs on the client.

import { prepareMeteo } from './prep/forcing.js';
import { buildModelInputs, POND_DEFAULTS } from './prep/lakeensemblr.js';
import { runFLake } from './flake/driver.js';
import { runSimstrat } from './simstrat/simstrat.js';

export { POND_DEFAULTS };

const HOUR_MS = 3600e3, DAY_MS = 86400e3;
const iso = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const toMs = (s) => Date.parse(s.replace(' ', 'T').slice(0, 16) + ':00Z');

/**
 * Run both models.
 * @param {object} hourly  Open-Meteo hourly arrays (fetchOpenMeteo() / parseOpenMeteoCsv())
 * @param {object} run     {latitude (required), start, stop ('YYYY-MM-DD HH:MM' UTC, stop inclusive),
 *                          skyView, any POND_DEFAULTS override, fixSimstratEndTime}
 *   fixSimstratEndTime: Simstrat 3.0.1 stops at 00:00 of the last day (its end-time bug, kept by
 *   default so the results match the original). true runs it to `stop`; earlier hours are unchanged.
 *   fixSimstratSnow: Simstrat 3.0.1 can leave snow on open water, which then heats up without limit
 *   (kept by default). true removes that snow (see simstrat.js iceUpdate).
 * @returns {object} {time: ['YYYY-MM-DD HH:MM', ...] hourly start..stop (UTC),
 *   flake: {ice, snow, Ts, Tb, Tm, hML, CT} (m, degC; null where the model has no value; hML mixed-layer
 *          depth and CT shape factor of the temperature profile, see src/water.js),
 *   simstrat: {ice, blackIce, whiteIce, snow, depths, T: [per depth]}, inputs, raw}
 */
export function runPond(hourly, run) {
  const meteo = prepareMeteo(hourly, { skyView: run.skyView });
  const inputs = buildModelInputs(meteo, run);
  const fl = runFLake(inputs.flake.cfg, inputs.flake.met);
  const ss = runSimstrat(inputs.simstrat, { fixEndTime: !!run.fixSimstratEndTime, fixSnowOnWater: !!run.fixSimstratSnow });

  const t0 = toMs(run.start), t1 = toMs(run.stop);
  const n = Math.round((t1 - t0) / HOUR_MS) + 1;
  const time = Array.from({ length: n }, (_, i) => iso(t0 + i * HOUR_MS));
  const blank = () => new Array(n).fill(null);
  const idx = (ms) => { const k = Math.round((ms - t0) / HOUR_MS); return k >= 0 && k < n ? k : -1; };

  // FLake: row i of output.dat is the state at the time of meteo row i (LakeEnsemblR read_flake_out)
  const flake = { ice: blank(), snow: blank(), Ts: blank(), Tb: blank(), Tm: blank(), hML: blank(), CT: blank() };
  inputs.flake.datetime.forEach((dt, i) => {
    const k = idx(toMs(dt));
    if (k < 0) return;
    flake.ice[k] = fl.H_ice[i]; flake.snow[k] = fl.H_snow[i];
    flake.Ts[k] = fl.Ts[i]; flake.Tb[k] = fl.Tb[i]; flake.Tm[k] = fl.Tm[i];
    flake.hML[k] = fl.h_ML[i]; flake.CT[k] = fl.C_T[i];
  });

  // Simstrat: output time in days since Jan 1 of the start year, rounded to the time step
  const y0 = Date.UTC(inputs.info.year, 0, 1);
  const nz = ss.zout.length;
  const simstrat = { ice: blank(), blackIce: blank(), whiteIce: blank(), snow: blank(),
    depths: ss.zout.map((z) => -z).reverse(), T: Array.from({ length: nz }, blank) };
  ss.t.forEach((d, i) => {
    const k = idx(y0 + Math.round(d * 24) * HOUR_MS);
    if (k < 0) return;
    simstrat.ice[k] = ss.TotalIceH[i]; simstrat.blackIce[k] = ss.BlackIceH[i];
    simstrat.whiteIce[k] = ss.WhiteIceH[i]; simstrat.snow[k] = ss.SnowH[i];
    for (let j = 0; j < nz; j++) simstrat.T[j][k] = ss.T[nz - 1 - j][i];   // surface first
  });
  return { time, flake, simstrat, inputs, raw: { meteo, flake: fl, simstrat: ss } };
}

// R round(x, 2) on a value LakeEnsemblR stored as a netCDF float (prec = "float")
function rRound2(x) {
  const lo = Math.floor(x * 100) / 100, hi = Math.ceil(x * 100) / 100;
  const dl = x - lo, dh = hi - x;
  if (dl < dh) return lo;
  if (dh < dl) return hi;
  return Math.round(lo * 100) % 2 === 0 ? lo : hi;
}

/** The results table of the original pipeline (results/ice_<name>.csv): ice and snow in cm. */
export function iceTable(res) {
  const cm = (v) => (v === null ? null : rRound2(100 * Math.fround(v)));
  const cmSnow = (v) => (v === null ? null : rRound2(100 * v));      // read from SnowH_out.dat, not netCDF
  return res.time.map((t, k) => ({
    datetime: t, ice_cm_FLake: cm(res.flake.ice[k]), ice_cm_Simstrat: cm(res.simstrat.ice[k]),
    snow_cm_Simstrat: cmSnow(res.simstrat.snow[k]),
  }));
}
