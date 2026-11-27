// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of scripts/prep_inputs.py (meteo part): Open-Meteo hourly data -> the LakeEnsemblR-style
// meteo table (meteo.csv) the original pipeline wrote. Physics, as documented in HANDOVER.md:
//   * Open-Meteo radiation and precipitation are preceding-hour sums stamped at the END of the
//     hour -> shifted back 1 h (row t takes them from row t+1; the last row keeps its own).
//   * Shortwave: no direct beam (low winter sun blocked by trees), skyView x diffuse.
//   * Longwave: Brutsaert clear sky + Crawford & Duchon cloud correction, mixed with canopy
//     emission (0.97 sigma T^4) for the (1 - skyView) part of the sky hidden by trees.
//   * Real cloud cover is passed on (otherwise LakeEnsemblR estimates it from shortwave).
// Every value is rounded like the Python script formatted it (see numfmt.js).

import { pyFixed } from './numfmt.js';

const SIGMA = 5.67e-8;

export const FORCING_DEFAULTS = Object.freeze({
  skyView: 0.93,      // visible sky fraction (longwave and diffuse), --sky-view
});

/**
 * @param {object} hourly  Open-Meteo hourly arrays (see openmeteo.js)
 * @param {object} [o]     {skyView}
 * @returns {object} columns of meteo.csv: datetime ('YYYY-MM-DD HH:MM:SS', UTC), wind [m/s],
 *   airT [degC], relh [%], swr, lwr [W/m2], p [Pa], precip, snow [mm/day], cloud [0-1]
 */
export function prepareMeteo(hourly, o = {}) {
  const skyView = o.skyView ?? FORCING_DEFAULTS.skyView;
  const n = hourly.time.length;
  const out = { datetime: [], wind: [], airT: [], relh: [], swr: [], lwr: [], p: [], precip: [], snow: [], cloud: [] };
  for (let i = 0; i < n; i++) {
    const j = Math.min(i + 1, n - 1);       // preceding-hour values stamped t+1 cover t..t+1
    const ta = hourly.temperature_2m[i], td = hourly.dew_point_2m[i];
    const cc = hourly.cloud_cover[i] / 100;
    const tk = ta + 273.15;
    const e_a = 6.112 * Math.exp(17.62 * td / (243.12 + td));       // vapour pressure [hPa]
    const eps_clr = 1.24 * (e_a / tk) ** (1 / 7);                   // Brutsaert clear sky
    const eps_sky = Math.min(1.0, cc + (1 - cc) * eps_clr);         // Crawford & Duchon
    const lw_in = skyView * eps_sky * SIGMA * tk ** 4 + (1 - skyView) * 0.97 * SIGMA * tk ** 4;
    const sw_in = skyView * hourly.diffuse_radiation[j];            // no direct beam
    out.datetime.push(hourly.time[i].replace('T', ' ') + ':00');
    out.wind.push(hourly.wind_speed_10m[i]);
    out.airT.push(ta);
    out.relh.push(hourly.relative_humidity_2m[i]);
    out.swr.push(pyFixed(sw_in, 1));
    out.lwr.push(pyFixed(lw_in, 1));
    out.p.push(pyFixed(hourly.surface_pressure[i] * 100, 0));
    out.precip.push(pyFixed(hourly.precipitation[j] * 24, 2));
    out.snow.push(pyFixed(hourly.snowfall[j] / 0.7 * 24, 2));      // cm snow -> mm water (Open-Meteo: cm / 0.7)
    out.cloud.push(pyFixed(cc, 2));
  }
  return out;
}

/** meteo.csv text as the Python script wrote it (for inspection and comparisons). */
export function meteoCsv(m) {
  const head = 'datetime,Ten_Meter_Elevation_Wind_Speed_meterPerSecond,Air_Temperature_celsius,' +
    'Relative_Humidity_percent,Shortwave_Radiation_Downwelling_wattPerMeterSquared,' +
    'Longwave_Radiation_Downwelling_wattPerMeterSquared,Surface_Level_Barometric_Pressure_pascal,' +
    'Precipitation_millimeterPerDay,Snowfall_millimeterPerDay,Cloud_Cover_decimalFraction';
  const rows = m.datetime.map((t, i) => [t, m.wind[i], m.airT[i], m.relh[i], m.swr[i].toFixed(1), m.lwr[i].toFixed(1),
    m.p[i].toFixed(0), m.precip[i].toFixed(2), m.snow[i].toFixed(2), m.cloud[i].toFixed(2)].join(','));
  return [head, ...rows].join('\n') + '\n';
}
