// hrv_algo.mjs
// Small, dependency-free HRV helpers.
// Exported API: computeFromRR(rrMs: number[]) -> { rmssd, sdnn, bpm }

function mean(xs) {
  if (!xs.length) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function sd(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const v =
    xs.reduce((acc, x) => acc + (x - m) * (x - m), 0) / (xs.length - 1);
  return Math.sqrt(v);
}

// Root-mean-square of successive differences
function rmssd(rr) {
  if (rr.length < 2) return 0;
  let sumSq = 0;
  for (let i = 1; i < rr.length; i++) {
    const d = rr[i] - rr[i - 1];
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / (rr.length - 1));
}

// Simple BPM estimate: 60,000 / mean RR
function bpmFromRR(rr) {
  if (!rr.length) return 0;
  const m = mean(rr);
  return m > 0 ? 60000 / m : 0;
}

/**
 * Compute basic HRV stats from RR (ms).
 * Returns rmssd (ms), sdnn (ms), bpm.
 */
export function computeFromRR(rrMs) {
  if (!Array.isArray(rrMs) || rrMs.length === 0) {
    return { rmssd: 0, sdnn: 0, bpm: 0 };
  }

  // light artifact guard: clamp RR to plausible bounds if needed
  const clean = rrMs.filter((x) => Number.isFinite(x) && x > 250 && x < 2500);

  return {
    rmssd: rmssd(clean),
    sdnn: sd(clean),
    bpm: bpmFromRR(clean),
  };
}

