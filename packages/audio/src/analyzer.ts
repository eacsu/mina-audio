import { binCount, jsTransform, type Transform } from "./fft.js";
import { measure, type AudioFormat } from "./format.js";

export interface PeakTail {
  time: number;
  duration: number;
  low: number;
  high: number;
  /** Mean square of the original samples in this envelope interval. */
  power?: number;
}
export interface SpectrumBlock {
  start: number;
  end: number;
  /** Center of the first column in seconds. Values are frame-major. */
  spectrumStart: number;
  values: Uint8Array;
  peakStart: number;
  peaks: Int16Array;
  powers?: Float32Array;
  levels: ReturnType<typeof measure>;
  tail?: PeakTail;
}

const int16 = (value: number) => Math.round(Math.max(-1, Math.min(1, value)) * 32767);

/** Only the unconsumed overlap survives between packets. A gap starts a new sample clock. */
export class BlockAnalyzer {
  private scratch = new Float32Array(0);
  private count = 0;
  private next = 0;
  private origin = 0;
  private previous = 0;
  private low = Infinity;
  private high = -Infinity;
  private energy = 0;

  constructor(
    readonly format: AudioFormat,
    readonly transform: Transform = jsTransform(format),
  ) {}
  process(samples: Float32Array, start: number): SpectrumBlock {
    const { sampleRate, fftSize, hop, waveHop, preEmphasis } = this.format;
    if (!this.count || Math.round((start - this.origin) * sampleRate) !== this.count) {
      this.origin = start;
      this.energy = 0;
      this.count = this.next = this.previous = 0;
      this.low = Infinity;
      this.high = -Infinity;
    }
    const before = this.count,
      after = before + samples.length;
    const buffered = Math.max(0, before - this.next);
    const length = Math.max(0, after - this.next);
    if (length > this.scratch.length) {
      const scratch = new Float32Array(Math.max(length, fftSize * 2, this.scratch.length * 2));
      scratch.set(this.scratch.subarray(0, buffered));
      this.scratch = scratch;
    }
    const peakOffset = before % waveHop;
    const peaks = new Int16Array(2 * Math.floor((peakOffset + samples.length) / waveHop));
    const powers = new Float32Array(peaks.length / 2);
    let p = 0;
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const index = before + i - this.next;
      if (index >= 0) this.scratch[index] = x - preEmphasis * this.previous;
      this.previous = x;
      this.energy += x * x;
      this.low = Math.min(this.low, x);
      this.high = Math.max(this.high, x);
      if ((before + i + 1) % waveHop === 0) {
        powers[p / 2] = this.energy / waveHop;
        this.energy = 0;
        peaks[p++] = int16(this.low);
        peaks[p++] = int16(this.high);
        this.low = Infinity;
        this.high = -Infinity;
      }
    }
    const frames = length < fftSize ? 0 : 1 + Math.floor((length - fftSize) / hop);
    const values = new Uint8Array(frames * binCount(this.format));
    const spectrumStart = this.origin + (this.next + fftSize / 2) / sampleRate;
    if (frames) {
      this.transform.run(this.scratch.subarray(0, length), frames, values);
      this.scratch.copyWithin(0, frames * hop, length);
      this.next += frames * hop;
    }
    this.count = after;
    const end = this.origin + after / sampleRate;
    const duration = (after % waveHop) / sampleRate;
    const tail = duration
      ? {
          time: end - duration / 2,
          duration,
          low: this.low,
          high: this.high,
          power: Math.fround(this.energy / (after % waveHop)),
        }
      : undefined;
    return {
      start: this.origin + before / sampleRate,
      end,
      spectrumStart,
      values,
      peaks,
      powers,
      tail,
      peakStart: this.origin + (before - peakOffset + waveHop / 2) / sampleRate,
      levels: measure(samples),
    };
  }
}
