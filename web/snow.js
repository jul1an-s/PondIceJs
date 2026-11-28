// SPDX-License-Identifier: GPL-3.0-or-later
//
// Snow falling behind the page in the dark theme: a fixed canvas under the panels, so it shows in
// the margins and gaps and never covers the chart. Off for people who ask their system for reduced
// motion. The browser pauses it in background tabs.

const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let canvas = null, ctx = null, raf = 0, last = 0, w = 0, h = 0, dpr = 1;
const flakes = [];

function flake(anywhere) {
  const r = 0.8 + Math.random() ** 2 * 2.6;            // mostly small flakes, a few big ones
  return {
    x: Math.random() * w, y: anywhere ? Math.random() * h : -4, r,
    vy: 14 + r * 12,                                    // px/s, big flakes fall faster
    phase: Math.random() * 2 * Math.PI, sway: 0.5 + Math.random(),
    alpha: 0.25 + 0.2 * r,
  };
}

function resize() {
  dpr = Math.min(2, devicePixelRatio || 1);
  w = innerWidth; h = innerHeight;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const n = Math.min(140, Math.round((w * h) / 11000));
  while (flakes.length < n) flakes.push(flake(true));
  flakes.length = n;
}

function frame(t) {
  const dt = last ? Math.min(0.05, (t - last) / 1000) : 0;
  last = t;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#ffffff';
  for (const f of flakes) {
    f.phase += f.sway * dt;
    f.y += f.vy * dt;
    f.x += (Math.sin(f.phase) * 10 + 5) * dt;         // sway and a light breeze
    if (f.y > h + 4) Object.assign(f, flake(false));
    if (f.x > w + 4) f.x = -4;
    ctx.globalAlpha = f.alpha;
    ctx.beginPath();
    ctx.arc(f.x, f.y, f.r, 0, 2 * Math.PI);
    ctx.fill();
  }
  raf = requestAnimationFrame(frame);
}

export function startSnow() {
  if (raf || reduce.matches) return;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.prepend(canvas);
    ctx = canvas.getContext('2d');
    addEventListener('resize', resize);
  }
  canvas.hidden = false;
  resize();
  last = 0;
  raf = requestAnimationFrame(frame);
}

export function stopSnow() {
  cancelAnimationFrame(raf);
  raf = 0;
  if (canvas) canvas.hidden = true;
}

/** Snow in the dark theme only; follows the reduced-motion setting when it changes. */
export function snowFor(theme) {
  if (theme === 'dark' && !reduce.matches) startSnow(); else stopSnow();
}
reduce.addEventListener?.('change', () => snowFor(document.documentElement.dataset.theme));
