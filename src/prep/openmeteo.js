// SPDX-License-Identifier: GPL-3.0-or-later
//
// Open-Meteo hourly weather: download in the browser (JSON) or read a CSV saved from the API.
// The location is always passed in by the caller (the UI keeps it in a cookie); nothing here
// knows where the pond is.

// Hourly variables of the original pipeline (scripts/fetch_openmeteo.sh without the soil
// temperatures, which the models never used).
export const HOURLY_VARS = [
  'temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'surface_pressure', 'cloud_cover',
  'wind_speed_10m', 'precipitation', 'rain', 'snowfall', 'snow_depth', 'shortwave_radiation',
  'direct_radiation', 'diffuse_radiation',
];

/**
 * Open-Meteo request URL, the same query as the original fetch script (wind in m/s, times in GMT).
 * @param {object} q  {latitude, longitude, startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD',
 *                     host (default api.open-meteo.com; use historical-forecast-api.open-meteo.com
 *                     for periods older than ~3 months), format: 'json' | 'csv'}
 */
export function openMeteoUrl(q) {
  if (!Number.isFinite(q.latitude) || !Number.isFinite(q.longitude)) throw new Error('Open-Meteo: latitude/longitude missing');
  const host = q.host ?? 'api.open-meteo.com';
  const p = new URLSearchParams({
    latitude: String(q.latitude), longitude: String(q.longitude), hourly: HOURLY_VARS.join(','),
    start_date: q.startDate, end_date: q.endDate, wind_speed_unit: 'ms', timezone: 'GMT',
  });
  if (q.format === 'csv') p.set('format', 'csv');
  return `https://${host}/v1/forecast?${p.toString().replace(/%2C/g, ',')}`;
}

/** Download hourly data as JSON; returns {latitude, longitude, elevation, hourly: {time: [...], var: [...]}}. */
export async function fetchOpenMeteo(q, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(openMeteoUrl({ ...q, format: 'json' }));
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(`Open-Meteo: ${body.reason ?? res.status}`);
  return checkHourly({ latitude: body.latitude, longitude: body.longitude, elevation: body.elevation, hourly: body.hourly });
}

const addDays = (d, n) => new Date(Date.parse(d + 'T00:00Z') + n * 86400e3).toISOString().slice(0, 10);

/**
 * Hourly data for startDate..endDate (UTC dates). The forecast API covers about the last 3 months
 * plus the forecast; older days come from the historical-forecast API (as the original pipeline
 * did for last winter) and the two parts are joined.
 */
export async function fetchOpenMeteoRange(q, fetchImpl = globalThis.fetch) {
  const today = q.today ?? new Date().toISOString().slice(0, 10);
  const split = addDays(today, -60);                 // forecast API from here on
  if (q.startDate >= split) return fetchOpenMeteo({ ...q, host: 'api.open-meteo.com' }, fetchImpl);
  const old = await fetchOpenMeteo({ ...q, endDate: addDays(split, -1), host: 'historical-forecast-api.open-meteo.com' }, fetchImpl);
  if (q.endDate < split) return old;
  const recent = await fetchOpenMeteo({ ...q, startDate: split, host: 'api.open-meteo.com' }, fetchImpl);
  const hourly = {};
  for (const k of Object.keys(recent.hourly)) hourly[k] = [...(old.hourly[k] ?? old.hourly.time.map(() => null)), ...recent.hourly[k]];
  return checkHourly({ ...recent, hourly });
}

/** Cut hours at the end where a needed variable is missing (the end of a forecast). */
export function trimIncomplete(d) {
  const n = d.hourly.time.length;
  let last = n - 1;
  while (last >= 0 && NEED.some((k) => k !== 'time' && !Number.isFinite(d.hourly[k][last]))) last--;
  const hourly = Object.fromEntries(Object.entries(d.hourly).map(([k, v]) => [k, v.slice(0, last + 1)]));
  return { ...d, hourly };
}

/**
 * Read the CSV the API returns with format=csv (header block, blank line, hourly table).
 * opts.trim: first cut incomplete hours at the end (a saved forecast), see trimIncomplete().
 */
export function parseOpenMeteoCsv(text, opts = {}) {
  const lines = text.replace(/\r/g, '').split('\n');
  const meta = Object.fromEntries(lines[0].split(',').map((k, i) => [k, lines[1].split(',')[i]]));
  const start = lines.findIndex((l) => l.startsWith('time,'));
  if (start < 0) throw new Error('Open-Meteo CSV: no "time" header');
  const names = lines[start].split(',').map((h) => h.replace(/ \(.*\)$/, ''));
  const hourly = Object.fromEntries(names.map((n) => [n, []]));
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue;
    line.split(',').forEach((v, i) => hourly[names[i]].push(i === 0 ? v : (v === '' ? null : Number(v))));
  }
  const d = checkHourly({ latitude: Number(meta.latitude), longitude: Number(meta.longitude), elevation: Number(meta.elevation), hourly });
  return checkComplete(opts.trim ? trimIncomplete(d) : d);
}

// variables the models need
const NEED = ['time', 'temperature_2m', 'relative_humidity_2m', 'dew_point_2m', 'surface_pressure', 'cloud_cover',
  'wind_speed_10m', 'precipitation', 'snowfall', 'diffuse_radiation'];

/** Throws if a needed variable is missing or has a gap (call trimIncomplete() first for forecasts). */
export function checkComplete(d) {
  for (const k of NEED) {
    const i = d.hourly[k].findIndex((v) => v === null || (k !== 'time' && !Number.isFinite(v)));
    if (i >= 0) throw new Error(`Open-Meteo: ${k} has no value at ${d.hourly.time[i]} (the models need complete hourly data)`);
  }
  return d;
}

function checkHourly(d) {
  for (const n of NEED) if (!Array.isArray(d.hourly[n])) throw new Error(`Open-Meteo: hourly variable ${n} missing`);
  const n = d.hourly.time.length;
  for (let i = 1; i < n; i++) {
    if (Date.parse(d.hourly.time[i] + 'Z') - Date.parse(d.hourly.time[i - 1] + 'Z') !== 3600e3) throw new Error(`Open-Meteo: times are not hourly at ${d.hourly.time[i]}`);
  }
  return d;
}
