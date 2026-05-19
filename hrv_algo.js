// hrv_algo.js (CommonJS)

function computeRMSSD(rr) {
  if (!rr || rr.length < 2) return 0;
  let sum = 0, n = 0;
  for (let i = 1; i < rr.length; i++) {
    const diff = rr[i] - rr[i - 1];
    sum += diff * diff;
    n++;
  }
  return n ? Math.sqrt(sum / n) : 0;
}

function computeSDNN(rr) {
  if (!rr || rr.length < 2) return 0;
  const mean = rr.reduce((a,b)=>a+b,0) / rr.length;
  const v = rr.reduce((a,x)=>a + Math.pow(x - mean, 2), 0) / (rr.length - 1);
  return Math.sqrt(Math.max(0, v));
}

function computeBPM(rr) {
  // estimate from last interval
  const last = rr[rr.length - 1];
  if (!last) return 0;
  return 60000 / last;
}

function computeFromRR(rrMs) {
  const rmssd = computeRMSSD(rrMs);
  const sdnn  = computeSDNN(rrMs);
  const bpm   = computeBPM(rrMs);
  return { rmssd, sdnn, bpm };
}

module.exports = { computeRMSSD, computeSDNN, computeBPM, computeFromRR };
