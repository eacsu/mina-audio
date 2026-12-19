import type { WavePeak } from "./history.js";
/** Bounded, sparse envelope. Unvisited intervals have no bins. */
export class PeakIndex {
  private step = 0.004;
  private bins = new Map<number, WavePeak>();
  private add(p: WavePeak) {
    const i = Math.floor(p.time / this.step);
    const bin = this.bins.get(i);
    if (bin) {
      bin.low = Math.min(bin.low, p.low);
      bin.high = Math.max(bin.high, p.high);
    } else this.bins.set(i, { time: (i + 0.5) * this.step, duration: this.step, low: p.low, high: p.high });
  }
  /** Summarize buffered samples for the overview without computing their spectra. */
  appendSamples(samples: Float32Array, start: number, rate: number) {
    const stride = Math.max(1, Math.floor(rate * this.step));
    const peaks: WavePeak[] = [];
    for (let i = 0; i < samples.length; i += stride) {
      const end = Math.min(i + stride, samples.length);
      let low = Infinity,
        high = -Infinity;
      for (let j = i; j < end; j++) {
        low = Math.min(low, samples[j]);
        high = Math.max(high, samples[j]);
      }
      peaks.push({ time: start + (i + end) / (2 * rate), duration: (end - i) / rate, low, high });
    }
    this.append(peaks);
  }
  append(peaks: readonly WavePeak[]) {
    for (const p of peaks) {
      this.add(p);
      if (this.bins.size > 8192) {
        const old = this.bins;
        this.bins = new Map();
        this.step *= 2;
        for (const bin of old.values()) this.add(bin);
      }
    }
    for (const notify of this.listeners) notify();
  }
  get peaks() {
    return this.bins.values();
  }
  private listeners = new Set<() => void>();
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
}
