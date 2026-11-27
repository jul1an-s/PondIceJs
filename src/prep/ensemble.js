// SPDX-License-Identifier: GPL-3.0-or-later
//
// Forecast uncertainty: port of scripts/split_ensemble.py and the band statistics of plot_ice.py.
// Open-Meteo's ensemble API (default model icon_seamless: control + 39/40 members, ~7 days) gives
// one column per member. Each member run is a copy of the deterministic hourly data in which every
// hour from `start` (normally "now") on is overwritten with the member's values, so all members share
// the spin-up and the weather up to now and differ only in the forecast.

import { HOURLY_VARS } from './openmeteo.js';

export function ensembleUrl(q) {
  const p = new URLSearchParams({
    latitude: String(q.latitude), longitude: String(q.longitude), hourly: HOURLY_VARS.join(','),
    models: q.model ?? 'icon_seamless', start_date: q.startDate, end_date: q.endDate, wind_speed_unit: 'ms', timezone: 'GMT',
  });
  return `https://ensemble-api.open-meteo.com/v1/ensemble?${p.toString().replace(/%2C/g, ',')}`;
}

export async function fetchEnsemble(q, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(ensembleUrl(q));
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(`Open-Meteo ensemble: ${body.reason ?? res.status}`);
  return body.hourly;
}

/** Ensemble hourly object -> {member: {var: Map(time -> value)}}; the control run is member '00'. */
export function readEnsemble(hourly) {
  const ens = {};
  for (const [col, vals] of Object.entries(hourly)) {
    if (col === 'time') continue;
    const m = col.match(/^(.+?)(?:_member(\d+))?$/);
    if (!HOURLY_VARS.includes(m[1])) continue;
    const mem = m[2] ?? '00';
    const map = new Map();
    vals.forEach((v, i) => { if (v !== null && Number.isFinite(v)) map.set(hourly.time[i], v); });
    (ens[mem] ??= {})[m[1]] = map;
  }
  return ens;
}

/** One hourly object per member (sorted by member number). `start`: ISO 'YYYY-MM-DDTHH:MM'. */
export function splitEnsemble(hourly, ensHourly, start) {
  const ens = readEnsemble(ensHourly);
  const out = [];
  for (const mem of Object.keys(ens).sort()) {
    const h = { time: hourly.time };
    for (const v of HOURLY_VARS) {
      if (!hourly[v]) continue;
      const src = ens[mem][v];
      // a variable missing in the ensemble (ICON EPS has no snow_depth) keeps its deterministic value
      h[v] = hourly.time.map((t, i) => (t >= start && src && src.has(t) ? src.get(t) : hourly[v][i]));
    }
    out.push({ member: mem, hourly: h });
  }
  return out;
}

/** numpy.nanpercentile(..., method='linear') of one column of values. */
export function percentile(values, q) {
  const v = values.filter((x) => x !== null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const pos = (v.length - 1) * q / 100, lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

/** Band of member series (arrays of equal length): {lo, med, hi} per index (plot_ice.py BAND 10-90). */
export function band(series, qlo = 10, qhi = 90) {
  const n = series[0].length;
  const lo = [], med = [], hi = [];
  for (let k = 0; k < n; k++) {
    const col = series.map((s) => s[k]);
    lo.push(percentile(col, qlo)); med.push(percentile(col, 50)); hi.push(percentile(col, qhi));
  }
  return { lo, med, hi };
}
