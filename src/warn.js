// SPDX-License-Identifier: GPL-3.0-or-later
// Warnings for code paths that were deliberately not ported (or only partly ported).
// Each message is printed once per session with console.warn, so a skipped feature that is
// reached at run time is impossible to miss. All warnings are also collected in `warnings`.

export const warnings = [];
const seen = new Set();

export function warnOnce(key, message) {
  if (seen.has(key)) return;
  seen.add(key);
  warnings.push(message);
  console.warn('[pond-ice] ' + message);
}

// For a feature of the original model that this port does not implement at all.
export function notPorted(feature) {
  warnOnce('not-ported:' + feature, `NOT PORTED: ${feature}. This part of the original model was skipped ` +
    'because the pond setup does not use it; results for this configuration are NOT validated.');
}
