// SPDX-License-Identifier: GPL-3.0-or-later
//
// The original pipeline passed every number through text files (Python -> CSV -> R -> model
// input files -> Fortran). The rounding on that path changes the model results in the last
// digits, so the port repeats it exactly with these helpers.

// Exact decimal expansion check: is x exactly halfway between two d-decimal numbers?
function isTie(x, d) {
  const s = Math.abs(x).toFixed(Math.min(d + 30, 100));
  const frac = s.slice(s.indexOf('.') + 1);
  return frac[d] === '5' && /^0*$/.test(frac.slice(d + 1));
}

/** Python f'{x:.{d}f}' (correct rounding of the binary value, ties to even), as a number. */
export function pyFixed(x, d) {
  if (!isTie(x, d)) return Number(x.toFixed(d));
  const k = Math.floor(Math.abs(x) * 10 ** d);          // the two candidates are k and k + 1
  const even = k % 2 === 0 ? k : k + 1;
  return Number((Math.sign(x) * even / 10 ** d).toFixed(d));
}

/** R signif(x, digits) (as written to the text files: the nearest double of the rounded decimal). */
export function signif(x, digits) {
  if (x === 0 || !Number.isFinite(x)) return x;
  return Number(x.toPrecision(digits));
}

/** A double after R wrote it to a text file with 15 significant digits and Fortran read it back. */
export const r15 = (x) => signif(x, 15);

/** R round(x) for the integer case: IEC 60559 rounding, ties to even. */
export function roundHalfEven(x) {
  const r = Math.round(x);
  return (Math.abs(x % 1) === 0.5 && r % 2 !== 0) ? r - 1 : r;
}

/** R mean(): long-double sum, divided by n, plus R's refinement step. Doubles are close enough
 *  here because the inputs (pressures in Pa) are integers and their sum is exact. */
export function rMean(a) {
  let s = 0;
  for (const v of a) s += v;
  s /= a.length;
  let t = 0;
  for (const v of a) t += v - s;
  return s + t / a.length;
}
