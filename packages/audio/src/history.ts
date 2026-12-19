import { BlockAnalyzer, type SpectrumBlock, type PeakTail } from "./analyzer.js";
import { audioFormat, type AnalyzerOptions, type AudioFormat, type measure } from "./format.js";
import { binCount, toByte, toDB } from "./fft.js";
export type { SpectrumBlock } from "./analyzer.js";
export interface PCMFrame {
  start: number;
  samples: Float32Array;
  sampleRate: number;
  reset?: boolean;
}
export type WavePeak = PeakTail;
export interface SpectrumFrame {
  time: number;
  duration: number;
  values: Uint8Array;
}
export interface AudioSummary {
  start: number;
  end: number;
  sampleRate: number;
  fftSize: number;
  peaks?: readonly WavePeak[];
  spectra?: readonly (SpectrumFrame | { time: number; duration: number; db: Float32Array })[];
  levels?: ReturnType<typeof measure>;
}
export interface AudioView {
  start: number;
  end: number;
  format: AudioFormat;
  peaks: WavePeak[];
  spectra: SpectrumFrame[];
}
type Samples = Int16Array | Uint8Array;

/** Chronological indexing works across wrap-around, including for a cursor far from live. */
class Rows<T extends Samples> {
  private times: Float64Array;
  private durations: Float64Array;
  count = 0;
  readonly data: T;
  constructor(
    readonly capacity: number,
    readonly width: number,
    ArrayType: new (length: number) => T,
  ) {
    this.times = new Float64Array(capacity);
    this.durations = new Float64Array(capacity);
    this.data = new ArrayType(capacity * width);
  }
  push(time: number, duration: number) {
    const i = this.count++ % this.capacity;
    this.times[i] = time;
    this.durations[i] = duration;
    return i * this.width;
  }
  between(start: number, end: number, visit: (time: number, duration: number, offset: number) => void) {
    let low = Math.max(0, this.count - this.capacity),
      high = this.count;
    while (low < high) {
      const middle = Math.floor((low + high) / 2),
        i = middle % this.capacity;
      if (this.times[i] + this.durations[i] / 2 <= start) low = middle + 1;
      else high = middle;
    }
    for (let n = low; n < this.count; n++) {
      const i = n % this.capacity;
      if (this.times[i] - this.durations[i] / 2 >= end) break;
      visit(this.times[i], this.durations[i], i * this.width);
    }
  }
  get bytes() {
    return this.data.byteLength + this.times.byteLength + this.durations.byteLength;
  }
}

function capacities(f: AudioFormat) {
  const samples = f.sampleRate * f.seconds;
  const peaks = [Math.ceil(samples / f.waveHop) + 2];
  while (peaks.at(-1)! > 1024) peaks.push(Math.ceil(peaks.at(-1)! / 2) + 1);
  return { peaks, frames: Math.ceil(samples / f.hop) + 2 };
}
export function historyBytes(options: AnalyzerOptions) {
  const format = audioFormat(options);
  const { peaks, frames } = capacities(format);
  return peaks[0] * 4 + frames * (binCount(format) + 16) + peaks.reduce((total, n) => total + n * 20, 0);
}

export class AudioHistory {
  readonly format: AudioFormat;
  private waves: Rows<Int16Array>[];
  private powers: Float32Array;
  private spectra: Rows<Uint8Array>;
  private analyzer?: BlockAnalyzer;
  private tail?: WavePeak;
  private origin = 0;
  private listeners = new Set<() => void>();
  private active = false;
  start = 0;
  end = 0;
  gaps = 0;
  version = 0;
  generation = 0;
  levels = { peakDB: -160, rmsDB: -160 };
  constructor(options: AnalyzerOptions) {
    const format = (this.format = audioFormat(options));
    if (historyBytes(format) > 128 * 1024 * 1024)
      throw new RangeError("分析窗口超过 128 MiB，请缩短历史或加大步长");
    const { peaks, frames } = capacities(format);
    this.powers = new Float32Array(peaks[0]);
    this.waves = peaks.map((n) => new Rows(n, 2, Int16Array));
    this.spectra = new Rows(frames, binCount(format), Uint8Array);
  }
  get bytes() {
    return this.powers.byteLength + this.spectra.bytes + this.waves.reduce((sum, w) => sum + w.bytes, 0);
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private publish() {
    this.version++;
    for (const listener of this.listeners) listener();
  }
  clear() {
    this.generation++;
    this.spectra.count = 0;
    for (const row of this.waves) row.count = 0;
    this.tail = this.analyzer = undefined;
    this.active = false;
    this.gaps = this.start = this.end = 0;
    this.levels = { peakDB: -160, rmsDB: -160 };
    this.publish();
  }
  private peak(time: number, duration: number, low: number, high: number, power?: number) {
    for (const row of this.waves) {
      const index = row.push(time, duration);
      if (row === this.waves[0]) this.powers[index / 2] = power ?? NaN;
      row.data[index] = low;
      row.data[index + 1] = high;
      if (row.count % 2) break;
      const prior = (index - 2 + row.data.length) % row.data.length;
      low = Math.min(low, row.data[prior]);
      high = Math.max(high, row.data[prior + 1]);
      time -= duration / 2;
      duration *= 2;
    }
  }
  private begin(start: number, end: number) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new RangeError("时间戳无效");
    if (!this.active) {
      this.origin = start;
      this.active = true;
    } else {
      const delta = Math.round((start - this.end) * this.format.sampleRate);
      if (delta < 0) throw new RangeError("时间戳倒退，请显式重置数据源");
      if (delta) {
        if (this.tail)
          this.peak(
            this.tail.time,
            this.tail.duration,
            Math.round(this.tail.low * 32767),
            Math.round(this.tail.high * 32767),
            this.tail.power,
          );
        this.gaps++;
      }
    }
    this.end = end;
    this.start = Math.max(this.origin, end - this.format.seconds);
    this.tail = undefined;
  }
  append(frame: PCMFrame) {
    if (
      frame.sampleRate !== this.format.sampleRate ||
      !Number.isFinite(frame.start) ||
      !frame.samples.length ||
      !frame.samples.every(Number.isFinite)
    )
      throw new Error("音频格式无效");
    if (frame.reset) this.clear();
    if (this.active && Math.round((frame.start - this.end) * frame.sampleRate) < 0)
      throw new RangeError("时间戳倒退，请显式重置数据源");
    this.analyzer ??= new BlockAnalyzer(this.format);
    this.appendBlock(this.analyzer.process(frame.samples, frame.start));
  }
  /** Compact frame-major blocks. Quantization is described independently from the display palette. */
  appendBlock(block: SpectrumBlock, range: readonly [number, number] = [-120, 0]) {
    const { hop, waveHop, sampleRate, fftSize } = this.format;
    const { start, end, values, peaks, peakStart, spectrumStart, levels } = block;
    const bins = this.spectra.width;
    const valid = (center: number, count: number, stride: number) =>
      count === 0 ||
      (Number.isFinite(center) &&
        center >= start - Math.max(fftSize, waveHop) / sampleRate &&
        center + ((count - 1) * stride) / sampleRate <= end + 1e-7);
    if (
      !(values instanceof Uint8Array) ||
      !(peaks instanceof Int16Array) ||
      values.length % bins ||
      peaks.length % 2 ||
      (block.powers &&
        (block.powers.length !== peaks.length / 2 ||
          !block.powers.every((n) => n >= 0 && Number.isFinite(n)))) ||
      !valid(spectrumStart, values.length / bins, hop) ||
      !valid(peakStart, peaks.length / 2, waveHop) ||
      ![...range, levels.peakDB, levels.rmsDB].every(Number.isFinite) ||
      range[1] <= range[0]
    )
      throw new RangeError("摘要时间、幅度或频点数量无效");
    for (let i = 0; i < peaks.length; i += 2)
      if (peaks[i] > peaks[i + 1]) throw new RangeError("包络数据无效");
    this.begin(start, end);
    // Reconstruct centers on a half-sample grid, independent of transport packet size.
    const peakSample = Math.round((peakStart - this.origin) * sampleRate * 2) / 2;
    const firstSample = Math.round((spectrumStart - this.origin) * sampleRate * 2) / 2;
    for (let i = 0; i < peaks.length; i += 2)
      this.peak(
        this.origin + (peakSample + (i / 2) * waveHop) / sampleRate,
        waveHop / sampleRate,
        peaks[i],
        peaks[i + 1],
        block.powers?.[i / 2],
      );
    for (let i = 0; i < values.length; i += bins) {
      const offset = this.spectra.push(
        this.origin + (firstSample + (i / bins) * hop) / sampleRate,
        hop / sampleRate,
      );
      if (range[0] === -120 && range[1] === 0) this.spectra.data.set(values.subarray(i, i + bins), offset);
      else
        for (let j = 0; j < bins; j++)
          this.spectra.data[offset + j] = toByte(range[0] + (values[i + j] * (range[1] - range[0])) / 255);
    }
    this.levels = levels;
    this.tail = block.tail;
    this.publish();
  }
  appendSummary(block: AudioSummary) {
    const { sampleRate, fftSize } = this.format;
    const { peaks = [], spectra = [], levels = { peakDB: -160, rmsDB: -160 } } = block;
    const valid = (
      item: { time: number; duration: number },
      i: number,
      items: readonly { time: number; duration: number }[],
    ) =>
      Number.isFinite(item.time) &&
      Number.isFinite(item.duration) &&
      item.duration > 0 &&
      item.time >= block.start - Math.max(fftSize, this.format.waveHop) / sampleRate &&
      item.time <= block.end &&
      (!i || item.time >= items[i - 1].time);
    if (
      block.sampleRate !== sampleRate ||
      block.fftSize !== fftSize ||
      ![levels.peakDB, levels.rmsDB].every(Number.isFinite) ||
      !peaks.every(valid) ||
      !spectra.every(valid) ||
      peaks.some((p) => !Number.isFinite(p.high - p.low) || p.low > p.high) ||
      spectra.some((s) =>
        "db" in s
          ? s.db.length !== this.spectra.width || !s.db.every(Number.isFinite)
          : s.values.length !== this.spectra.width,
      )
    )
      throw new RangeError("摘要时间、幅度或频点数量无效");
    this.begin(block.start, block.end);
    for (const p of peaks)
      this.peak(
        p.time,
        p.duration,
        Math.round(Math.max(-1, Math.min(1, p.low)) * 32767),
        Math.round(Math.max(-1, Math.min(1, p.high)) * 32767),
        p.power,
      );
    for (const s of spectra) {
      const offset = this.spectra.push(s.time, s.duration);
      this.spectra.data.set("db" in s ? Uint8Array.from(s.db, toByte) : s.values, offset);
    }
    this.levels = levels;
    this.publish();
  }
  read(time: number, bin: number) {
    if (!(time >= this.start && time < this.end && Number.isInteger(bin))) return undefined;
    let value: number | undefined;
    this.spectra.between(time, time + 1e-7, (_, __, offset) => {
      if (bin >= 0 && bin < this.spectra.width) value = toDB(this.spectra.data[offset + bin]);
    });
    return value;
  }
  /** Borrowed rows remain valid until the next append. Snapshots use view(). */
  range(start: number, end: number, step = 0, kind?: "wave" | "spectrum"): AudioView {
    const available = Math.max(start, this.start);
    const peaks: WavePeak[] = [],
      spectra: SpectrumFrame[] = [];
    if (kind !== "spectrum") {
      const resolution = (step * this.format.sampleRate) / this.format.waveHop;
      const level = this.gaps
        ? 0
        : Math.min(this.waves.length - 1, Math.floor(Math.log2(Math.max(1, resolution))));
      let cursor = available;
      for (let i = level; i >= 0; i--) {
        const row = this.waves[i];
        row.between(cursor, end, (time, duration, index) => {
          if (time + duration / 2 <= cursor + 1e-9) return;
          const power = i === 0 ? this.powers[index / 2] : undefined;
          peaks.push({
            time,
            duration,
            low: row.data[index] / 32767,
            high: row.data[index + 1] / 32767,
            power: Number.isFinite(power) ? power : undefined,
          });
          cursor = time + duration / 2;
        });
      }
      if (this.tail && this.end > available && this.end - this.tail.duration < end) peaks.push(this.tail);
    }
    if (kind !== "wave")
      this.spectra.between(available, end, (time, duration, index) => {
        spectra.push({
          time,
          duration,
          values: this.spectra.data.subarray(index, index + this.spectra.width),
        });
      });
    return { start, end, format: this.format, peaks, spectra };
  }
  view(seconds = this.format.seconds, end = this.end): AudioView {
    if (!(seconds > 0) || !Number.isFinite(seconds) || !Number.isFinite(end))
      throw new RangeError("时间窗口无效");
    const result = this.range(end - seconds, end);
    for (const frame of result.spectra) frame.values = frame.values.slice();
    return result;
  }
}
