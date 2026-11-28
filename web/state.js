// SPDX-License-Identifier: GPL-3.0-or-later
//
// What the page remembers: the pond location, its settings and the run options.
//  - Cookie "pondice" (this browser only; never sent anywhere but to this site's own static host,
//    which ignores it).
//  - Measurements: the samples in data/measurements.csv, unless the user typed their own; those go to
//    sessionStorage (this tab only, deleted with it).
//  - Share link: everything in the #fragment of the URL. Browsers never send the fragment to the
//    server, so the location does not end up in the code, the repository or the host's logs.
// A link's fragment wins over the cookie; the page then saves it to the cookie and removes it from
// the address bar, so later changes are not overridden by the old link on reload.

import { SETTINGS, DEFAULTS } from '../src/config.js';

const COOKIE = 'pondice';
const MEAS_KEY = 'pondice.measurements';

export const BLANK = Object.freeze({
  lat: null, lon: null, name: '', start: '', days: 7, ensemble: false, settings: { ...DEFAULTS },
});

const cookiePath = () => (typeof location === 'undefined' ? '/' : location.pathname.replace(/[^/]*$/, ''));

export function loadCookie() {
  const m = document.cookie.split('; ').find((c) => c.startsWith(COOKIE + '='));
  if (!m) return null;
  try { return sanitize(JSON.parse(decodeURIComponent(m.slice(COOKIE.length + 1)))); } catch { return null; }
}

export function saveCookie(state) {
  const v = encodeURIComponent(JSON.stringify(compact(state)));
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${COOKIE}=${v}; max-age=${400 * 86400}; path=${cookiePath()}; SameSite=Lax${secure}`;
}

export function clearCookie() {
  document.cookie = `${COOKIE}=; max-age=0; path=${cookiePath()}; SameSite=Lax`;
  clearMeasurements();
}

/** The user's own measurements in this tab, or null for the samples. */
export function loadMeasurements() {
  try {
    localStorage.removeItem(MEAS_KEY);                  // an earlier version kept them there
    return sessionStorage.getItem(MEAS_KEY);
  } catch { return null; }
}
export const saveMeasurements = (text) => { try { sessionStorage.setItem(MEAS_KEY, text); } catch { /* storage blocked */ } };
export const clearMeasurements = () => { try { sessionStorage.removeItem(MEAS_KEY); } catch { /* storage blocked */ } };

/**
 * The sample measurements (data/measurements.csv: ice; data/water_temperatures.csv: water temperature)
 * as lines of the measurement box, in the browser's local time.
 */
export async function loadSampleMeasurements() {
  const pad = (n) => String(n).padStart(2, '0');
  const local = (date, h, min) => {
    const d = new Date(`${date}T${h}:${min}:00Z`);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const rows = async (url) => { const r = await fetch(url); return r.ok ? (await r.text()).split('\n').slice(1) : []; };
  const lines = [];
  for (const row of await rows('data/measurements.csv')) {           // datetime_utc,ice_cm,kind,note
    const m = row.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}),([0-9.]+),(\w+)/);
    if (m) lines.push(`${local(m[1], m[2], m[3])}, ${m[4]}, ${m[5] === 'exact' ? 'exact' : 'min'}`);
  }
  for (const row of await rows('data/water_temperatures.csv')) {     // datetime_utc,water_C,depth_m,note
    const m = row.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}),(-?[0-9.]+),([0-9.]+)/);
    if (m) lines.push(`${local(m[1], m[2], m[3])}, ${m[4]} °C, ${m[5]} m`);
  }
  return lines.join('\n');
}

// only the settings that differ from the defaults are stored or shared
function compact(state) {
  const settings = Object.fromEntries(Object.entries(state.settings).filter(([k, v]) => DEFAULTS[k] !== v));
  return { ...state, settings };
}

const num = (v, lo, hi) => { const x = Number(v); return v !== null && v !== '' && Number.isFinite(x) && x >= lo && x <= hi ? x : null; };
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s));

/** Bring a stored or shared state into shape; unknown keys and bad values fall back to the defaults. */
export function sanitize(raw) {
  const s = { ...BLANK, settings: { ...DEFAULTS } };
  if (!raw || typeof raw !== 'object') return s;
  s.lat = num(raw.lat, -90, 90); s.lon = num(raw.lon, -180, 180);
  if (s.lat === null || s.lon === null) s.lat = s.lon = null;
  s.name = typeof raw.name === 'string' ? raw.name.slice(0, 80) : '';
  s.start = isDate(raw.start) ? raw.start : '';
  s.days = num(raw.days, 1, 16) ?? BLANK.days;
  s.ensemble = raw.ensemble === true;
  for (const d of SETTINGS) {
    const v = raw.settings?.[d.key];
    if (d.type === 'bool') { if (typeof v === 'boolean') s.settings[d.key] = v; } else if (num(v, d.min, d.max) !== null) s.settings[d.key] = Number(v);
  }
  return s;
}

/** Share link fragment: #lat=..&lon=..&name=..&start=..&days=..&ens=1&<setting>=<value>... */
export function toHash(state) {
  const p = new URLSearchParams();
  if (state.lat !== null) { p.set('lat', state.lat.toFixed(5)); p.set('lon', state.lon.toFixed(5)); }
  if (state.name) p.set('name', state.name);
  if (state.start) p.set('start', state.start);
  if (state.days !== BLANK.days) p.set('days', String(state.days));
  if (state.ensemble) p.set('ens', '1');
  for (const [k, v] of Object.entries(compact(state).settings)) p.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  return '#' + p.toString();
}

/** Parse a fragment made by toHash(). Returns null if it holds no location or settings. */
export function fromHash(hash) {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  if (![...p.keys()].length) return null;
  const raw = { lat: p.get('lat'), lon: p.get('lon'), name: p.get('name') ?? '', start: p.get('start') ?? '',
    days: p.get('days') ?? BLANK.days, ensemble: p.get('ens') === '1', settings: {} };
  for (const d of SETTINGS) {
    if (!p.has(d.key)) continue;
    raw.settings[d.key] = d.type === 'bool' ? p.get(d.key) === '1' : Number(p.get(d.key));
  }
  return sanitize(raw);
}
