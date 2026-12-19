import type { Source } from "./renderer.js";

export const silence = { peakDB: -160, rmsDB: -160 };

/** Read only the last 40 ms at the audio clock, independent of the decoder's read position. */
export function playbackLevels(source: Source, time: number) {
  if (time <= source.start || time > source.end) return silence;
  const start = Math.max(source.start, time - 0.04);
  const peaks = "view" in source ? source.range(start, time, 0, "wave").peaks : source.peaks;
  let lo = 0,
    hi = peaks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const p = peaks[mid];
    if (p.time + p.duration / 2 <= start) lo = mid + 1;
    else hi = mid;
  }
  let peak = 0,
    energy = 0;
  for (let i = lo; i < peaks.length; i++) {
    const p = peaks[i];
    const left = p.time - p.duration / 2;
    if (left >= time) break;
    const overlap = Math.min(time, left + p.duration) - Math.max(start, left);
    if (overlap < 1e-9) continue;
    peak = Math.max(peak, Math.abs(p.low), Math.abs(p.high));
    // Old summaries may only carry extrema, from which RMS cannot be recovered.
    energy += (p.power ?? NaN) * overlap;
  }
  return {
    peakDB: 20 * Math.log10(Math.max(1e-8, peak)),
    rmsDB: 10 * Math.log10(Math.max(1e-16, energy / (time - start))),
  };
}
