// SPDX-License-Identifier: GPL-3.0-or-later
//
// The web page: location (map, cookie, share link), settings form, weather download, model runs and
// the chart. Everything runs in the browser; the only requests leave to Open-Meteo (weather) and
// OpenStreetMap (map tiles).

import { SETTINGS, DEFAULTS, checkSettings, toRunSettings, maxInflow, wedgeBathymetry } from '../src/config.js';
import { fetchOpenMeteoRange, trimIncomplete, parseOpenMeteoCsv, checkComplete } from '../src/prep/openmeteo.js';
import { fetchEnsemble, readEnsemble, splitEnsemble, band } from '../src/prep/ensemble.js';
import { lerMeanDepth } from '../src/prep/lakeensemblr.js';
import { runPond, iceTable } from '../src/pipeline.js';
import { warnings } from '../src/warn.js';
import { snowFor } from './snow.js';
import { waterAt } from '../src/water.js';
import { BLANK, sanitize, loadCookie, saveCookie, clearCookie, toHash, fromHash, loadMeasurements, saveMeasurements,
  clearMeasurements, loadSampleMeasurements } from './state.js';
import { drawChart, setRange } from './chart.js';

const theme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

const $ = (id) => document.getElementById(id);
const DAY = 86400e3, HOUR = 3600e3;
const SWITCH_HOURS = 48;

// ---------------------------------------------------------------- state
let state = sanitize(null);
{
  const shared = fromHash(location.hash);
  if (shared) {
    state = shared;
    saveCookie(state);
    history.replaceState(null, '', location.pathname + location.search);   // the cookie has it now
  } else state = loadCookie() ?? sanitize(null);
}
const save = () => saveCookie(state);

// ---------------------------------------------------------------- time helpers
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const utcMs = (s) => Date.parse(s.replace(' ', 'T').slice(0, 16) + ':00Z');
const localStr = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const tzName = () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'local time';

/** Default start: Oct 24 of the current ice season (the original runs' start, with 9.5 C water). */
function defaultStart(now = Date.now()) {
  const d = new Date(now), y = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  const s = `${y}-10-24`;
  return Date.parse(s) < now - 2 * DAY ? s : isoDate(now - 14 * DAY);
}
const startDate = () => state.start || defaultStart();

// ---------------------------------------------------------------- status and errors
function status(msg) { $('status').textContent = msg; }
let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
function showError(msg) { const e = $('error'); e.hidden = !msg; e.textContent = msg ?? ''; }
function showWarnings(extra) {
  const box = $('warnings');
  box.replaceChildren();
  // informational messages of the port that need no attention here
  const quiet = (w) => /snow module is on/.test(w) || (state.settings.fixSimstratEndTime && /last forcing date before simulation end/.test(w));
  const list = [...new Set([...extra, ...warnings])].filter((w) => !quiet(w));
  for (const w of list) {
    const p = document.createElement('p');
    p.className = /NOT PORTED|unreliable|bug/.test(w) ? 'warn strong' : 'warn';
    p.textContent = w;
    box.append(p);
  }
}

// ---------------------------------------------------------------- location and map
let map = null, marker = null;
function initMap() {
  if (typeof L === 'undefined') { $('map').textContent = 'The map library did not load.'; return; }
  const has = state.lat !== null;
  map = L.map('map', { scrollWheelZoom: false }).setView(has ? [state.lat, state.lon] : [50, 10], has ? 16 : 4);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  map.on('click', (e) => setLocation(e.latlng.lat, e.latlng.lng));
  // the map sits in the closed settings pane: Leaflet needs its size once the pane opens
  $('setup').addEventListener('toggle', () => {
    if (!$('setup').open) return;
    map.invalidateSize();
    if (state.lat !== null) map.setView([state.lat, state.lon], Math.max(map.getZoom(), 15));
  });
  map.on('focus', () => map.scrollWheelZoom.enable());
  map.on('blur', () => map.scrollWheelZoom.disable());
  placeMarker();
}
function placeMarker() {
  if (!map) return;
  if (state.lat === null) { if (marker) { marker.remove(); marker = null; } return; }
  if (!marker) {
    marker = L.marker([state.lat, state.lon], { draggable: true, title: 'Pond' }).addTo(map);
    marker.on('dragend', () => { const p = marker.getLatLng(); setLocation(p.lat, p.lng); });
  } else marker.setLatLng([state.lat, state.lon]);
}
function setLocation(lat, lon, { pan = false } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  state.lat = Math.round(lat * 1e5) / 1e5;
  state.lon = Math.round(((lon + 540) % 360 - 180) * 1e5) / 1e5;
  $('loc-lat').value = state.lat; $('loc-lon').value = state.lon;
  placeMarker();
  if (pan && map) map.setView([state.lat, state.lon], Math.max(map.getZoom(), 15));
  save();
  csvWeather = null;                               // a new place: back to its forecast
  autoRun(800);
}
function initLocation() {
  $('loc-name').value = state.name;
  if (state.lat !== null) { $('loc-lat').value = state.lat; $('loc-lon').value = state.lon; }
  $('loc-name').addEventListener('input', () => { state.name = $('loc-name').value.slice(0, 80); setTitle(); save(); });
  const fromInputs = () => setLocation(parseFloat($('loc-lat').value), parseFloat($('loc-lon').value), { pan: true });
  $('loc-lat').addEventListener('change', fromInputs);
  $('loc-lon').addEventListener('change', fromInputs);
  $('geo').addEventListener('click', () => {
    if (!navigator.geolocation) { toast('This browser cannot tell its position.'); return; }
    toast('Asking the browser for your position...');
    navigator.geolocation.getCurrentPosition(
      (p) => { setLocation(p.coords.latitude, p.coords.longitude, { pan: true }); toast('Position set. Drag the marker onto the pond if it is a bit off.'); },
      (e) => { toast(`No position: ${e.message}`); }, { enableHighAccuracy: true, timeout: 15000 });
  });
  const share = async () => {
    if (state.lat === null) { openSetup(); toast('Place the pond on the map first.'); return; }
    const link = location.origin + location.pathname + toHash(state);
    const box = $('share-link');
    box.value = link; box.hidden = false;
    try { await navigator.clipboard.writeText(link); toast('Link copied. Anyone who opens it sees this pond.'); } catch { openSetup(); box.select(); toast('Copy the link from the box in the settings.'); }
  };
  $('share').addEventListener('click', share);
  $('share2').addEventListener('click', share);
  $('forget').addEventListener('click', () => {
    clearCookie();
    try { sessionStorage.removeItem(WEATHER_STORE); } catch { /* storage blocked */ }
    state = sanitize(null);
    location.reload();
  });
}
function openSetup() {
  $('setup').open = true;
  $('setup').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function setTitle() {
  const t = state.name ? `Ice on ${state.name}` : 'Pond ice';
  $('title').textContent = t;
  document.title = t;
}

// ---------------------------------------------------------------- settings form
function initSettings() {
  const form = $('settings-form');
  let group = null, fs = null;
  for (const d of SETTINGS) {
    if (d.group !== group) {
      group = d.group;
      fs = document.createElement('fieldset');
      fs.innerHTML = `<legend>${group}</legend>`;
      form.append(fs);
    }
    const row = document.createElement('label');
    row.className = d.type === 'bool' ? 'check' : 'setting';
    row.title = d.help;
    const input = document.createElement('input');
    input.id = 'set-' + d.key;
    input.dataset.key = d.key;
    if (d.type === 'bool') {
      input.type = 'checkbox';
      row.append(input, ' ' + d.label);
    } else {
      Object.assign(input, { type: 'number', min: d.min, max: d.max, step: d.step });
      const name = document.createElement('span');
      name.textContent = d.label;
      const unit = document.createElement('span');
      unit.className = 'unit';
      unit.textContent = d.unit;
      row.append(name, input, unit);
    }
    const help = document.createElement('small');
    help.textContent = d.help;
    help.id = 'help-' + d.key;
    row.append(help);
    fs.append(row);
    input.addEventListener('input', () => {
      state.settings[d.key] = d.type === 'bool' ? input.checked : (input.value === '' ? NaN : Number(input.value));
      settingsChanged();
      autoRun();
    });
  }
  $('reset').addEventListener('click', () => { state.settings = { ...DEFAULTS }; fillSettings(); settingsChanged(); autoRun(0); });
  fillSettings();
  settingsChanged();
}
function fillSettings() {
  for (const d of SETTINGS) {
    const el = $('set-' + d.key);
    if (d.type === 'bool') el.checked = state.settings[d.key]; else el.value = state.settings[d.key];
  }
}
function settingsChanged() {
  const s = state.settings;
  const err = checkSettings(s);
  const box = $('settings-errors');
  box.hidden = !err.length;
  box.textContent = err.join('. ');
  for (const k of ['inflowQ', 'inflowT']) $('set-' + k).disabled = !s.inflowOn;
  const geomOk = !checkSettings({ ...s, inflowOn: false }).length;
  $('help-inflowQ').textContent = geomOk ? `Constant inflow; at most ${maxInflow(s)} L/s for this pond shape` : 'Constant inflow';
  const n = SETTINGS.filter((d) => s[d.key] !== d.def).length;
  $('changed').textContent = n ? `(${n} changed from the original)` : '(the original pond)';
  if (geomOk) drawProfile(s);
  if (!err.length) save();
}
function drawProfile(s) {
  const W = 320, H = 120, x0 = 10, x1 = W - 10, y0 = 18;
  const deep = Math.max(1, s.maxDepth);
  const sy = (z) => y0 + (z / deep) * (H - y0 - 14);
  const pts = `${x0},${y0} ${x1},${y0} ${x1},${sy(s.maxDepth)} ${x0},${sy(s.shallowDepth)}`;
  const bathy = wedgeBathymetry(s.length, s.width, s.shallowDepth, Math.round(s.maxDepth * 10) / 10);
  const mean = lerMeanDepth(bathy);
  $('profile').innerHTML = `
    <polygon class="water" points="${pts}"/>
    <line class="surface" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y0}"/>
    <text x="${x0}" y="12" font-size="10">${s.length} m long, ${s.width} m wide</text>
    <text x="${x0 + 2}" y="${sy(s.shallowDepth) + 12}" font-size="10">${s.shallowDepth} m</text>
    <text x="${x1 - 2}" y="${sy(s.maxDepth) + 12}" font-size="10" text-anchor="end">${s.maxDepth} m</text>`;
  $('profile-caption').textContent = `Cross-section along the length (depth exaggerated). Surface ${(s.length * s.width).toLocaleString()} m², ` +
    `mean depth ${mean} m, volume about ${Math.round(mean * s.length * s.width).toLocaleString()} m³.`;
}

// ---------------------------------------------------------------- run options
function initRun() {
  $('run-start').value = startDate();
  $('run-start').max = isoDate(Date.now() - DAY);
  $('run-start').min = '2022-01-01';
  $('run-days').value = state.days;
  $('run-ensemble').checked = state.ensemble;
  const note = () => {
    $('start-note').textContent = `The water temperature on this date is set under Pond settings (now ${state.settings.tInit} °C). ` +
      (state.start ? '' : 'Default: Oct 24 of this ice season, as in the original runs. The forecast always starts now.');
  };
  note();
  $('run-start').addEventListener('change', () => {
    const v = $('run-start').value;
    state.start = !v || v === defaultStart() ? '' : v;
    note(); save(); autoRun();
  });
  $('run-days').addEventListener('change', () => {
    state.days = Math.min(16, Math.max(1, Math.round(+$('run-days').value || 7)));
    $('run-days').value = state.days; save(); autoRun();
  });
  $('run-ensemble').addEventListener('change', () => { state.ensemble = $('run-ensemble').checked; save(); autoRun(0); });
  $('set-tInit').addEventListener('input', note);
  // Run: the live forecast again (after a CSV file), at once; the weather is still reused for 30 min
  $('run-btn').addEventListener('click', () => { csvWeather = null; clearTimeout(autoTimer); run(); });
  $('csv-file').addEventListener('change', async () => {
    const f = $('csv-file').files[0];
    if (!f) return;
    try { csvWeather = parseOpenMeteoCsv(await f.text(), { trim: true }); run(); } catch (e) { showError(String(e.message ?? e)); }
    $('csv-file').value = '';
  });
  // back on a page left open for a while: newer forecast
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && lastRunAt && Date.now() - lastRunAt > WEATHER_TTL) autoRun(0);
  });
}

// ---------------------------------------------------------------- measurements
// One per line, local time:
//   ice:   "2026-11-25 13:58, 2.5, exact"   (or "2.5 cm"; "min" for "at least")
//   water: "2026-11-29 14:00, 3.5 °C, 0.3 m" (°C or C; depth below the water surface, default 0.1 m)
const WATER_DEPTH = 0.1;
const num = (x) => Number(x.replace(',', '.'));
function parseMeasurements(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?\s*[,;\t ]\s*(-?[0-9]+(?:[.,][0-9]+)?)\s*(°\s*C|cm|C)?\s*(?:[,;\t ]\s*(.*))?$/i);
    if (!m) continue;
    const t = `${m[1]} ${pad(m[2] ?? 12)}:${m[3] ?? '00'}`, rest = (m[6] ?? '').trim();
    if (m[5] && !/^cm$/i.test(m[5])) {
      const dm = rest.match(/^([0-9]+(?:[.,][0-9]+)?)\s*(cm|m)?\b/i);
      const depth = dm ? num(dm[1]) * (/^cm$/i.test(dm[2] ?? '') ? 0.01 : 1) : WATER_DEPTH;
      out.push({ t, C: num(m[4]), depth: Math.round(depth * 100) / 100, kind: 'water' });
    } else {
      out.push({ t, cm: num(m[4]), kind: /^min|^least|^>/i.test(rest) ? 'min' : 'exact' });
    }
  }
  return out;
}
// The sample measurements show until the user types their own, which then hold for this tab.
let samples = '';
function showMeasurementSource(own) {
  $('measure-note').textContent = own
    ? 'Your own measurements: they replace the samples in this tab and are deleted when it closes.'
    : 'Sample measurements from the forest pond. Type your own to replace them (for this tab only).';
  $('samples').hidden = !own;
}
async function initMeasurements() {
  const own = loadMeasurements();
  $('measurements').addEventListener('input', () => {
    saveMeasurements($('measurements').value);
    showMeasurementSource(true);
    if (last) render(last);
  });
  $('samples').addEventListener('click', () => {
    clearMeasurements();
    $('measurements').value = samples;
    showMeasurementSource(false);
    if (last) render(last);
  });
  showMeasurementSource(own !== null);
  if (own !== null) { $('measurements').value = own; $('measure').open = true; }
  try { samples = await loadSampleMeasurements(); } catch { samples = ''; }
  if (own === null && loadMeasurements() === null) {           // nothing typed meanwhile
    $('measurements').value = samples;
    if (last) render(last);
  }
}

// ---------------------------------------------------------------- weather (downloaded once, then reused)
// Open-Meteo updates its forecasts at most hourly, so a download is reused for 30 minutes, also after
// a reload. It is kept in sessionStorage: this tab only, deleted by the browser when the tab closes,
// and expired downloads are deleted when the page loads. Each download reaches the longest forecast
// (16 days; the ensemble 8 days), so changing the pond, the forecast days or a later start date needs
// no new download; only another place, an earlier start or a new day does.
const WEATHER_TTL = 30 * 60e3, WEATHER_STORE = 'pondice.weather', WEATHER_KEEP = 3;
const cache = new Map();
try { localStorage.removeItem(WEATHER_STORE); } catch { /* storage blocked */ }   // an earlier version kept it there
try {
  for (const [k, v] of JSON.parse(sessionStorage.getItem(WEATHER_STORE) ?? '[]')) cache.set(k, v);
} catch { /* nothing stored */ }
storeWeather();                                    // drops what has expired
function storeWeather() {
  const keep = [...cache].filter(([, v]) => Date.now() - v.at < WEATHER_TTL).slice(-WEATHER_KEEP);
  cache.clear();
  for (const [k, v] of keep) cache.set(k, v);
  try {
    if (keep.length) sessionStorage.setItem(WEATHER_STORE, JSON.stringify(keep)); else sessionStorage.removeItem(WEATHER_STORE);
  } catch {
    try { sessionStorage.removeItem(WEATHER_STORE); } catch { /* blocked: memory only */ }
  }
}
async function weather(kind, q, fetcher) {
  const key = [kind, q.latitude, q.longitude, q.endDate].join('|');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < WEATHER_TTL && hit.startDate <= q.startDate) return hit;
  const entry = { at: Date.now(), startDate: q.startDate, data: await fetcher() };
  cache.delete(key);
  cache.set(key, entry);
  storeWeather();
  return entry;                                    // {at: download time (ms), startDate, data}
}
/** The hours of the UTC days first..last. */
function sliceDays(d, first, last) {
  const keep = d.hourly.time.map((t) => t.slice(0, 10) >= first && t.slice(0, 10) <= last);
  return { ...d, hourly: Object.fromEntries(Object.entries(d.hourly).map(([k, v]) => [k, v.filter((_, i) => keep[i])])) };
}

// ---------------------------------------------------------------- running the models
let last = null, lastRunAt = 0, running = false, again = false, csvWeather = null, autoTimer = null;
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Every change runs the models again, shortly after the last keystroke (the weather is reused). */
function autoRun(delay = 400) {
  clearTimeout(autoTimer);
  autoTimer = setTimeout(() => run({ auto: true }), delay);
}

async function run({ auto = false } = {}) {
  if (running) { again = true; return; }          // run once more with the newest settings when this one ends
  const csv = csvWeather;
  const err = checkSettings(state.settings);
  if (err.length) {
    if (auto) { status('Waiting for valid pond settings (see Settings).'); return; }
    openSetup(); $('settings').open = true; showError('Fix the pond settings first: ' + err.join('. ')); return;
  }
  if (!csv && state.lat === null) { if (!auto) { openSetup(); toast('Place the pond on the map first.'); } return; }
  showError('');
  running = true;
  $('welcome').hidden = true;
  $('results').hidden = false;
  $('uncertainty').hidden = false;
  $('run-btn').disabled = true;
  const t0 = performance.now();
  try {
    const now = Date.now();
    const nowHour = Math.floor(now / HOUR) * HOUR;
    let hourly, start, lat, weatherAt = null, ensAt = null;
    const extra = [];
    if (csv) {
      hourly = csv.hourly;
      lat = state.lat ?? csv.latitude;
      const first = hourly.time[0].slice(0, 10);
      start = (startDate() >= first ? startDate() : first) + ' 00:00';
      extra.push(`Weather from the loaded CSV file (${hourly.time[0]} to ${hourly.time.at(-1)} UTC).`);
    } else {
      const today = isoDate(now);
      const q = { latitude: state.lat, longitude: state.lon, startDate: startDate(), endDate: isoDate(now + 15 * DAY), today };
      status('Getting the weather forecast...');
      const w = await weather('forecast', q, () => fetchOpenMeteoRange(q));
      weatherAt = w.at;
      hourly = checkComplete(trimIncomplete(sliceDays(w.data, startDate(), isoDate(now + (state.days - 1) * DAY)))).hourly;
      lat = state.lat;
      start = startDate() + ' 00:00';
    }
    const stop = hourly.time.at(-1).replace('T', ' ');
    if (utcMs(stop) - utcMs(start) < 2 * DAY) throw new Error('The weather data cover less than two days after the start date.');
    const runOpts = { latitude: lat, start, stop, ...toRunSettings(state.settings) };

    status('Computing the ice...');
    await tick();
    const res = runPond(hourly, runOpts);
    checkResult(res, runOpts, extra);
    const out = { res, table: iceTable(res), hourly, runOpts, nowMs: csv ? null : nowHour, members: null, ens: null };

    if (state.ensemble && !csv) {
      // the members replace the hours of the deterministic run they cover; the chart stops where it stops
      const eq = { latitude: state.lat, longitude: state.lon, startDate: isoDate(now), endDate: isoDate(now + 7 * DAY) };
      status('Getting the ensemble forecast...');
      const ew = await weather('ensemble', eq, () => fetchEnsemble(eq));
      const ensHourly = ew.data;
      ensAt = ew.at;
      const nowIso = new Date(nowHour).toISOString().slice(0, 16);
      const members = splitEnsemble(hourly, ensHourly, nowIso);
      const runs = [];
      for (let i = 0; i < members.length; i++) {
        status(`Computing ensemble run ${i + 1} of ${members.length}...`);
        await tick();
        const r = runPond(members[i].hourly, runOpts);
        runs.push(iceTable(r).map((row, k) => ({ ...row, snow_cm_FLake: r.flake.snow[k] === null ? null : 100 * r.flake.snow[k] })));
      }
      out.members = runs;
      out.ens = readEnsemble(ensHourly);
      out.nowIso = nowIso;
    }
    last = out;
    lastRunAt = Date.now();
    render(out);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    // when the weather was downloaded (it is reused for up to 30 min), not just when the models ran
    const when = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const source = weatherAt === null ? 'Weather from your CSV file' : `Weather downloaded ${when(weatherAt)}`;
    const ens = out.members ? ` · ${out.members.length} ensemble runs (downloaded ${clock(ensAt)})` : '';
    status(`${source}${ens} · computed in ${secs} s`);
    showWarnings(extra);
  } catch (e) {
    console.error(e);
    status('');
    showError(String(e.message ?? e));
  } finally {
    running = false;
    $('run-btn').disabled = false;
    if (again) { again = false; autoRun(0); }
  }
}

// Model output that is not usable: say so instead of drawing it
function checkResult(res, runOpts, extra) {
  const bad = (a) => a.some((v) => v !== null && !Number.isFinite(v));
  if (bad(res.flake.ice) || bad(res.flake.Ts) || bad(res.simstrat.ice) || bad(res.simstrat.T[0])) {
    throw new Error('The models became unstable with these settings (values are not numbers). Try a deeper or larger pond or less inflow.');
  }
  const mean = lerMeanDepth(runOpts.bathymetry);
  const iceMax = Math.max(...res.flake.ice.filter((v) => v !== null), ...res.simstrat.ice.filter((v) => v !== null));
  if (iceMax > mean / 2) {
    extra.push(`The modelled ice reaches ${(100 * iceMax).toFixed(0)} cm, more than half the pond's mean depth (${(100 * mean).toFixed(0)} cm). ` +
      'Neither model can freeze a pond to the bottom, so these results are unreliable.');
  }
  if (runOpts.flakeSnow) extra.push('FLake snow on the ice is on: an option the original runs never used, so it is not validated.');
}

// ---------------------------------------------------------------- chart
function render(out) {
  const { res, table, hourly, nowMs, members } = out;
  const tUtc = res.time.map(utcMs);
  const t = tUtc.map(localStr);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 16);
  const hIdx = new Map(hourly.time.map((x, i) => [x, i]));
  const hv = (name, f = (x) => x) => tUtc.map((ms) => { const i = hIdx.get(iso(ms)); return i === undefined || hourly[name][i] === null ? null : f(hourly[name][i]); });
  const col = (rows, k) => rows.map((r) => r[k]);
  const flakeSnow = state.settings.flakeSnow;

  const d = {
    theme: theme(), time: t, xRange: null, now: nowMs ? localStr(nowMs) : null, switchAt: null,
    ice: { FLake: col(table, 'ice_cm_FLake'), Simstrat: col(table, 'ice_cm_Simstrat') },
    snowOnIce: { Simstrat: col(table, 'snow_cm_Simstrat'), ...(flakeSnow ? { FLake: res.flake.snow.map((v) => (v === null ? null : 100 * v)) } : {}) },
    air: hv('temperature_2m'), snowGround: hv('snow_depth', (x) => 100 * x),
    measurements: [], snowGroundNote: '', water: null,
  };
  const measured = parseMeasurements($('measurements').value).filter((m) => m.t >= t[0] && m.t <= t.at(-1));
  d.measurements = measured.filter((m) => m.kind !== 'water');
  const water = measured.filter((m) => m.kind === 'water').sort((a, b) => (a.t < b.t ? -1 : 1));
  if (water.length) {
    const depth = water.at(-1).depth;                // the models at the depth of the latest measurement
    d.water = { depth, ...waterAt(res, depth), measurements: water };
  }
  if (members) {
    d.members = Object.keys(out.ens).length;
    d.switchAt = localStr(nowMs + SWITCH_HOURS * HOUR);
    d.iceBand = {};
    for (const m of ['FLake', 'Simstrat']) d.iceBand[m] = band(members.map((r) => col(r, 'ice_cm_' + m)));
    d.snowOnIceBand = { Simstrat: band(members.map((r) => col(r, 'snow_cm_Simstrat'))) };
    if (flakeSnow) d.snowOnIceBand.FLake = band(members.map((r) => col(r, 'snow_cm_FLake')));
    // weather bands from the ensemble members, from now to the end of the run
    const ens = out.ens, mems = Object.keys(ens).sort();
    const et = [...ens['00'].temperature_2m.keys()].filter((x) => x >= out.nowIso && x <= iso(tUtc.at(-1))).sort();
    const etLocal = et.map((x) => localStr(utcMs(x)));
    const temps = mems.map((m) => et.map((x) => ens[m].temperature_2m?.get(x) ?? null));
    d.airBand = { t: etLocal, ...band(temps) };
    let snows;
    if (ens['00'].snow_depth && ens['00'].snow_depth.size) snows = mems.map((m) => et.map((x) => { const v = ens[m].snow_depth?.get(x); return v === undefined ? null : 100 * v; }));
    else {
      // ICON EPS has no snow depth: snow at the start of the forecast plus the members' new snow summed up
      const i0 = hIdx.get(et[0]);
      const sd0 = i0 === undefined ? 0 : 100 * (hourly.snow_depth[i0] ?? 0);
      snows = mems.map((m) => { let s = sd0; return et.map((x) => (s += ens[m].snowfall?.get(x) ?? 0)); });
      d.snowGroundNote = 'Snow band: new snowfall summed up (no melt or settling)';
    }
    d.snowGroundBand = { t: etLocal, ...band(snows) };
  }
  const end = tUtc.at(-1);
  const recentFrom = Math.max(tUtc[0], (nowMs ?? end) - 12 * DAY);
  d.xRange = [localStr(recentFrom), localStr(end + 3 * HOUR)];
  out.ranges = { recent: d.xRange, all: [t[0], localStr(end + 3 * HOUR)] };
  d.notesEl = $('chart-notes');
  $('chart').classList.toggle('with-water', !!d.water);   // a fourth panel needs more height
  drawChart($('chart'), d);
  drawnNarrow = $('chart').clientWidth < 640;
  summarize(out, d, tUtc);
  $('chart-tools').hidden = false;
  $('tz-note').textContent = `Times in ${tzName()}.`;
}

function initChartTools() {
  $('range-recent').addEventListener('click', () => last && setRange($('chart'), last.ranges.recent));
  $('range-all').addEventListener('click', () => last && setRange($('chart'), last.ranges.all));
  $('download').addEventListener('click', () => {
    if (!last) return;
    const { res, table, members } = last;
    const bands = members ? Object.fromEntries(['FLake', 'Simstrat'].map((m) => [m, band(members.map((r) => r.map((x) => x['ice_cm_' + m])))])) : null;
    const head = ['datetime_utc', 'local_time', 'ice_cm_FLake', 'ice_cm_Simstrat', 'snow_cm_Simstrat', 'snow_cm_FLake', 'water_surface_C_FLake', 'water_surface_C_Simstrat'];
    if (bands) for (const m of ['FLake', 'Simstrat']) head.push(`ice_cm_${m}_p10`, `ice_cm_${m}_p50`, `ice_cm_${m}_p90`);
    const f = (v, n = 2) => (v === null || v === undefined || !Number.isFinite(v) ? 'NA' : v.toFixed(n));
    const lines = [head.join(',')];
    table.forEach((r, k) => {
      const row = [r.datetime, localStr(utcMs(r.datetime)), f(r.ice_cm_FLake), f(r.ice_cm_Simstrat), f(r.snow_cm_Simstrat),
        f(res.flake.snow[k] === null ? null : 100 * res.flake.snow[k]), f(res.flake.Ts[k], 3), f(res.simstrat.T[0][k], 3)];
      if (bands) for (const m of ['FLake', 'Simstrat']) row.push(f(bands[m].lo[k]), f(bands[m].med[k]), f(bands[m].hi[k]));
      lines.push(row.join(','));
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/csv' }));
    a.download = `ice_${(state.name || 'pond').replace(/[^\w-]+/g, '_')}_${table[0].datetime.slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}

// ---------------------------------------------------------------- summary cards
const fmtCm = (lo, hi) => {
  if (hi === null) return '–';
  if (hi < 0.5) return 'No ice';
  const a = Math.round(lo), b = Math.round(hi);
  return a === b ? `${b} cm` : `${a}–${b} cm`;
};
function summarize(out, d, tUtc) {
  const { table, nowMs } = out;
  const pick = (k) => {
    const f = table[k].ice_cm_FLake, s = table[k].ice_cm_Simstrat;
    const v = [f, s].filter((x) => x !== null);
    return { f, s, lo: v.length ? Math.min(...v) : null, hi: v.length ? Math.max(...v) : null };
  };
  const both = (k) => table[k].ice_cm_FLake !== null && table[k].ice_cm_Simstrat !== null;
  let kNow = nowMs ? tUtc.findIndex((ms) => ms >= nowMs) : -1;
  if (kNow < 0) kNow = tUtc.length - 1;
  let kEnd = tUtc.length - 1;
  while (kEnd > 0 && !both(kEnd)) kEnd--;
  const cm = (v) => (v === null ? '–' : v.toFixed(1));
  const detail = (p) => `<span class="nowrap"><span class="dot flake"></span>FLake ${cm(p.f)}</span> · ` +
    `<span class="nowrap"><span class="dot simstrat"></span>Simstrat ${cm(p.s)} cm</span>`;
  const n = pick(kNow);
  $('now-label').textContent = nowMs ? 'Ice now' : 'Ice at the start of the data';
  $('now-value').textContent = fmtCm(n.lo, n.hi);
  $('now-detail').innerHTML = detail(n);
  const e = pick(kEnd);
  const endDate = new Date(tUtc[kEnd]).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  $('end-label').textContent = `${endDate} (forecast)`;
  if (d.iceBand) {
    const lo = Math.min(d.iceBand.FLake.lo[kEnd] ?? Infinity, d.iceBand.Simstrat.lo[kEnd] ?? Infinity);
    const hi = Math.max(d.iceBand.FLake.hi[kEnd] ?? -Infinity, d.iceBand.Simstrat.hi[kEnd] ?? -Infinity);
    $('end-value').textContent = fmtCm(lo, hi);
    $('end-detail').textContent = '8 of 10 ensemble runs end up in this range';
  } else {
    $('end-value').textContent = fmtCm(e.lo, e.hi);
    $('end-detail').innerHTML = detail(e);
  }
  const air = d.air, aNow = air[kNow];
  const ahead = air.slice(kNow).filter((x) => x !== null);
  $('air-value').textContent = aNow === null || aNow === undefined ? '–' : `${Math.round(aNow)} °C`;
  $('air-detail').textContent = ahead.length ? `coldest ahead ${Math.round(Math.min(...ahead))} °C, warmest ${Math.round(Math.max(...ahead))} °C` : '';
  $('summary').hidden = false;
}

// ---------------------------------------------------------------- theme
function initTheme() {
  const label = () => { $('theme').textContent = theme() === 'dark' ? 'Light' : 'Dark'; };
  label();
  snowFor(theme());
  $('theme').addEventListener('click', () => {
    const next = theme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    label();
    snowFor(next);
    try { localStorage.setItem('pondice.theme', next); } catch { /* storage blocked */ }
    if (last) render(last);
  });
}

// ---------------------------------------------------------------- phone turned
// The chart's phone layout (no legend, no end labels) is chosen when it is drawn: redraw when the
// width crosses the threshold, e.g. when a phone is turned.
let drawnNarrow = null, resizeTimer = null;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (last && ($('chart').clientWidth < 640) !== drawnNarrow) render(last); }, 200);
});

// ---------------------------------------------------------------- start
setTitle();
initTheme();
$('open-setup').addEventListener('click', openSetup);
initLocation();
initSettings();
initRun();
initMeasurements();
initChartTools();
initMap();
if (state.lat !== null) run();
else { $('welcome').hidden = false; $('results').hidden = true; $('uncertainty').hidden = true; $('setup').open = true; }
