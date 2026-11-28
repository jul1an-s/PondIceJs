// SPDX-License-Identifier: GPL-3.0-or-later
//
// The interactive version of the original figure (scripts/plot_ice.py): ice thickness of both models
// with measurements, air temperature, snow. Same panels and conventions as the original:
//  - with an ensemble, the band is the 10-90 % range of the member runs ("8 of 10 likely outcomes");
//  - the line is the normal forecast up to now + 48 h, then the ensemble median (dashed);
//  - "N cm Model" labels at the end of each ice line; the forecast part is shaded.
// Dark (default) and light themes, series colours from the turbo colormap.
// Uses Plotly (global `Plotly`, web/vendor/plotly-basic.min.js).

// Series colours are samples of the turbo colormap (Google, Apache-2.0), position in brackets. Each theme
// has its own steps: bright ones on dark, dark ones on light, all >= 3:1 against the chart except the
// snow fill. FLake blue, Simstrat orange, snow cyan in both. The same values are in web/style.css.
export const THEMES = {
  dark: {
    ink: '#eef1f6', ink2: '#9aa3b5', grid: '#232937', zero: '#4a5263', hoverBg: '#1b2030', future: 'rgba(255,255,255,0.035)',
    FLake: '#3e9bfe' /* 0.20 */, Simstrat: '#fea431' /* 0.70 */, air: '#a4fc3c' /* 0.50 */, snow: '#19d5cd' /* 0.30 */,
    snowFill: 'rgba(25,213,205,0.25)', marker: '#ffffff', dotRing: '#141821',
  },
  light: {
    ink: '#10131a', ink2: '#5b6272', grid: '#e6e9ef', zero: '#a3a9b6', hoverBg: '#ffffff', future: 'rgba(16,19,26,0.035)',
    FLake: '#4559cb' /* 0.10 */, Simstrat: '#f05b12' /* 0.80 */, air: '#a11201' /* 0.95 */, snow: '#28bceb' /* 0.25 */,
    snowFill: 'rgba(40,188,235,0.3)', marker: '#10131a', dotRing: '#ffffff',
  },
};
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
const BAND_ALPHA = 0.22;
const SMOOTH = { shape: 'spline', smoothing: 0.5 };

const lastValid = (v) => { for (let i = v.length - 1; i >= 0; i--) if (v[i] !== null && Number.isFinite(v[i])) return i; return -1; };
const maxOf = (...arrs) => Math.max(0, ...arrs.flat().filter((x) => x !== null && Number.isFinite(x)));

/** Band traces (lower edge, then upper edge filled down to it). */
function bandTraces(t, b, color, yaxis) {
  return [
    { x: t, y: b.lo, yaxis, mode: 'lines', line: { width: 0, ...SMOOTH }, hoverinfo: 'skip', showlegend: false },
    { x: t, y: b.hi, yaxis, mode: 'lines', line: { width: 0, ...SMOOTH }, fill: 'tonexty', fillcolor: rgba(color, BAND_ALPHA),
      hoverinfo: 'skip', showlegend: false },
  ];
}

/**
 * Line traces: the normal run `v` (solid) up to `switchAt`, then the ensemble median (dashed).
 * Without a median, just the normal run. Returns {traces, end: [time, value] of the line's end}.
 */
function switchLine(t, v, med, switchAt, style) {
  const { name, color, width, yaxis, unit, digits = 1, legend = true, fill = null } = style;
  const hover = `${name}: %{y:.${digits}f} ${unit}<extra></extra>`;
  const base = { mode: 'lines', yaxis, hovertemplate: hover };
  if (!med || !switchAt) {
    const k = lastValid(v);
    const tr = { ...base, x: t, y: v, name, line: { color, width, ...SMOOTH }, showlegend: legend };
    if (fill) Object.assign(tr, { fill: 'tozeroy', fillcolor: fill });
    return { traces: [tr], end: k >= 0 ? [t[k], v[k]] : null };
  }
  const solid = v.map((x, i) => (t[i] <= switchAt ? x : null));
  const dashed = med.map((x, i) => (t[i] >= switchAt ? x : null));
  const k = lastValid(dashed);
  return {
    traces: [
      { ...base, x: t, y: solid, name, line: { color, width, ...SMOOTH }, showlegend: legend },
      { ...base, x: t, y: dashed, name: `${name} (middle of the ensemble)`, line: { color, width, dash: 'dash', ...SMOOTH }, showlegend: false },
    ],
    end: k >= 0 ? [t[k], dashed[k]] : null,
  };
}

/**
 * @param {HTMLElement} div
 * @param {object} d  {theme: 'dark' | 'light', time: local time strings, now, switchAt, xRange: [a, b],
 *   ice: {FLake, Simstrat} (cm), iceBand: {FLake, Simstrat: {lo, med, hi}} | null,
 *   snowOnIce: {Simstrat, FLake?} (cm), snowOnIceBand: {Simstrat, FLake?} | null,
 *   air (degC), airBand, snowGround (cm), snowGroundBand, snowGroundNote, measurements: [{t, cm, kind}], members,
 *   water: {depth (m), FLake, Simstrat (degC at that depth), measurements: [{t, C, depth}]} | null (adds a panel)}
 */
export function drawChart(div, d) {
  const C = THEMES[d.theme] ?? THEMES.dark;
  // Phones (portrait): no legend, no end labels and the axis titles flush with the panel's left edge, so
  // the plot gets nearly the whole width; the cards above name the models by colour.
  const narrow = div.clientWidth < 640;
  const ML = narrow ? 34 : 54;                     // left margin: axis title + tick labels
  const t = d.time, traces = [], annotations = [];
  const sw = d.switchAt, end = t[t.length - 1];

  // ---- ice (panel 1) ----
  let ymax = 1.0;
  const ends = [];
  for (const m of ['Simstrat', 'FLake']) {
    const b = d.iceBand?.[m];
    if (b) { traces.push(...bandTraces(t, b, C[m], 'y')); ymax = Math.max(ymax, maxOf(b.hi)); }
    const L = switchLine(t, d.ice[m], b?.med, sw, { name: m, color: C[m], width: 3, yaxis: 'y', unit: 'cm', fill: b ? null : rgba(C[m], 0.08) });
    traces.push(...L.traces);
    ymax = Math.max(ymax, maxOf(d.ice[m]));
    if (L.end) ends.push({ m, x: L.end[0], y: L.end[1] });
  }
  for (const ms of d.measurements ?? []) {
    const exact = ms.kind === 'exact';
    traces.push({ x: [ms.t], y: [ms.cm], yaxis: 'y', mode: 'markers', name: exact ? `Measured ${ms.cm} cm` : `Measured at least ${ms.cm} cm`,
      marker: { symbol: exact ? 'diamond' : 'triangle-up', size: 11, color: C.marker, line: { width: 0 } },
      hovertemplate: `${exact ? 'measured' : 'at least'} %{y} cm<extra></extra>` });
    ymax = Math.max(ymax, ms.cm);
  }
  ends.sort((a, b) => a.y - b.y);
  let prev = -Infinity;
  for (const e of ends) {
    const y = Math.max(e.y, prev + 0.08 * ymax);
    prev = y;
    // the dot at the line's end in the series colour; next to it (not on phones) the value in text colour
    traces.push({ x: [e.x], y: [e.y], yaxis: 'y', mode: 'markers', marker: { size: 9, color: C[e.m], line: { width: 2, color: C.dotRing } },
      hoverinfo: 'skip', showlegend: false });
    if (!narrow) {
      annotations.push({ x: e.x, y, yref: 'y', text: `<b>${e.y.toFixed(0)} cm</b> ${e.m}`, showarrow: false, xanchor: 'left', xshift: 9,
        font: { size: 13, color: C.ink } });
    }
  }

  // ---- air temperature (panel 2) ----
  if (d.airBand) traces.push(...bandTraces(d.airBand.t, d.airBand, C.air, 'y2'));
  {
    const med = d.airBand ? alignTo(t, d.airBand.t, d.airBand.med) : null;
    traces.push(...switchLine(t, d.air, med, sw, { name: 'Air', color: C.air, width: 1.8, yaxis: 'y2', unit: '°C', legend: false }).traces);
  }

  // ---- snow (panel 3) ----
  let sdMax = maxOf(d.snowGround);
  if (d.snowGroundBand) { traces.push(...bandTraces(d.snowGroundBand.t, d.snowGroundBand, C.snow, 'y3')); sdMax = Math.max(sdMax, maxOf(d.snowGroundBand.hi)); }
  {
    const med = d.snowGroundBand ? alignTo(t, d.snowGroundBand.t, d.snowGroundBand.med) : null;
    traces.push(...switchLine(t, d.snowGround, med, sw, { name: 'Snow on the ground', color: C.snow, width: 1.5, yaxis: 'y3', unit: 'cm',
      fill: d.snowGroundBand ? null : C.snowFill }).traces);
  }
  for (const m of ['Simstrat', 'FLake']) {
    const v = d.snowOnIce?.[m];
    if (!v) continue;
    const b = d.snowOnIceBand?.[m];
    if (b) { traces.push(...bandTraces(t, b, C[m], 'y3')); sdMax = Math.max(sdMax, maxOf(b.hi)); }
    traces.push(...switchLine(t, v, b?.med, sw, { name: `Snow on the ice (${m})`, color: C[m], width: 2, yaxis: 'y3', unit: 'cm' }).traces);
    sdMax = Math.max(sdMax, maxOf(v));
  }

  // ---- water temperature (panel 4, only with water measurements): both models at the measured depth ----
  if (d.water) {
    const w = d.water;
    for (const m of ['Simstrat', 'FLake']) {
      traces.push({ x: t, y: w[m], yaxis: 'y4', mode: 'lines', name: `${m}, water at ${w.depth} m`, showlegend: false,
        line: { color: C[m], width: 2, ...SMOOTH }, hovertemplate: `${m} water: %{y:.1f} °C<extra></extra>` });
    }
    traces.push({ x: w.measurements.map((x) => x.t), y: w.measurements.map((x) => x.C), customdata: w.measurements.map((x) => x.depth),
      yaxis: 'y4', mode: 'markers', name: 'Water measured', marker: { symbol: 'circle', size: 10, color: C.marker, line: { width: 0 } },
      hovertemplate: 'measured %{y} °C at %{customdata} m<extra></extra>' });
  }

  // ---- layout ----
  // panel heights (fractions of the plot): ice, [water,] air, snow
  const domains = d.water
    ? { yaxis: [0.56, 1], yaxis4: [0.39, 0.51], yaxis2: [0.2, 0.33], yaxis3: [0, 0.14] }
    : { yaxis: [0.48, 1], yaxis2: [0.22, 0.42], yaxis3: [0, 0.16] };
  const shapes = [];
  if (d.now) {
    shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: d.now, x1: end, y0: 0, y1: 1, fillcolor: C.future, line: { width: 0 }, layer: 'below' });
    shapes.push({ type: 'line', xref: 'x', yref: 'paper', x0: d.now, x1: d.now, y0: 0, y1: 1, line: { color: C.ink2, width: 1, dash: 'dot' } });
    // phones: a short label centred on the line, so it fits wherever "now" ends up after zooming
    annotations.push({ x: d.now, y: 1, yref: 'paper', yanchor: 'bottom', showarrow: false, font: { size: 11, color: C.ink2 },
      ...(narrow ? { text: 'now', xanchor: 'center' } : { text: 'now · forecast →', xanchor: 'left', xshift: 4 }) });
  }
  // notes on the bands: inside the chart, or below it on phones (d.notesEl), where they would not fit
  const notes = [];
  const below = d.water ? domains.yaxis4 : domains.yaxis2;          // the panel under the ice
  if (d.members) notes.push({ y: (below[1] + domains.yaxis[0]) / 2 - 0.02, yanchor: 'bottom', text: `Shaded: 8 of 10 likely outcomes (${d.members} ensemble runs). Dashed: their middle, after 48 h.` });
  if (d.snowGroundNote) notes.push({ y: domains.yaxis3[1], yanchor: 'top', text: d.snowGroundNote });
  if (d.water) {
    annotations.push({ xref: 'paper', yref: 'paper', x: 0, xanchor: 'left', xshift: 4, y: domains.yaxis4[1], yanchor: 'top', showarrow: false,
      font: { size: 11, color: C.ink2 },
      text: narrow ? `Models at ${d.water.depth} m` : `Models at ${d.water.depth} m below the water surface${d.members ? ' (normal forecast)' : ''}` });
  }
  if (!narrow) {
    for (const n of notes) annotations.push({ xref: 'paper', yref: 'paper', x: 0, xanchor: 'left', showarrow: false, font: { size: 11, color: C.ink2 }, ...n });
  }
  if (d.notesEl) {
    d.notesEl.textContent = narrow ? notes.map((n) => n.text.replace(/\.?$/, '.')).join(' ') : '';
    d.notesEl.hidden = !(narrow && notes.length);
  }
  const axis = { gridcolor: C.grid, zeroline: false, linecolor: C.grid, tickfont: { color: C.ink2, size: 11 }, title: { font: { color: C.ink2, size: 12 }, standoff: 8 } };
  const titles = { yaxis: 'Ice (cm)', yaxis2: 'Air (°C)', yaxis3: 'Snow (cm)', ...(d.water ? { yaxis4: 'Water (°C)' } : {}) };
  // Plotly places axis titles relative to the tick labels; on phones they are drawn as annotations at the
  // div's left edge instead, in line with the status text above the chart
  const title = (k) => (narrow ? { text: '' } : { ...axis.title, text: titles[k] });
  if (narrow) {
    for (const k of Object.keys(titles)) {
      annotations.push({ xref: 'paper', yref: 'paper', x: 0, xanchor: 'left', xshift: -ML, y: (domains[k][0] + domains[k][1]) / 2,
        yanchor: 'middle', textangle: -90, text: titles[k], showarrow: false, borderpad: 0, font: { color: C.ink2, size: 12 } });
    }
  }
  const layout = {
    autosize: true, paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)',
    font: { family: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', color: C.ink },
    margin: { l: ML, r: narrow ? 12 : 104, t: narrow ? 24 : 44, b: 34 }, hovermode: 'x unified',
    hoverlabel: { bgcolor: C.hoverBg, bordercolor: C.grid, font: { color: C.ink, size: 12 } },
    showlegend: !narrow, legend: { orientation: 'h', traceorder: 'normal', x: 0, y: 1.06, yanchor: 'bottom', font: { size: 12, color: C.ink }, bgcolor: 'rgba(0,0,0,0)' },
    xaxis: { type: 'date', anchor: 'y3', range: d.xRange, showgrid: false, linecolor: C.grid, tickfont: { color: C.ink2, size: 11 },
      tickformat: '%b %d', hoverformat: '%a %b %d, %H:%M', showspikes: true, spikemode: 'across', spikethickness: 1, spikecolor: C.ink2, spikedash: 'dot' },
    yaxis: { ...axis, domain: domains.yaxis, range: [-0.3, ymax * 1.15], title: title('yaxis') },
    yaxis2: { ...axis, domain: domains.yaxis2, title: title('yaxis2'), zeroline: true, zerolinecolor: C.zero, zerolinewidth: 1 },
    yaxis3: { ...axis, domain: domains.yaxis3, range: [0, Math.max(3, sdMax * 1.3)], title: title('yaxis3') },
    ...(d.water ? { yaxis4: { ...axis, domain: domains.yaxis4, title: title('yaxis4'), rangemode: 'tozero' } } : {}),
    shapes, annotations,
  };
  const config = { responsive: true, displaylogo: false, displayModeBar: narrow ? false : 'hover',
    modeBarButtonsToRemove: ['select2d', 'lasso2d', 'autoScale2d', 'zoomIn2d', 'zoomOut2d'],
    toImageButtonOptions: { filename: 'pond_ice', scale: 2 } };
  return Plotly.react(div, traces, layout, config);
}

// values of a band series (times tb) on the times t of the main series (null where missing)
function alignTo(t, tb, v) {
  const at = new Map(tb.map((x, i) => [x, v[i]]));
  return t.map((x) => (at.has(x) ? at.get(x) : null));
}

export function setRange(div, range) {
  return Plotly.relayout(div, { 'xaxis.range': range });
}
