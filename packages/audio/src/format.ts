/** Seconds, Hz and amplitude dBFS throughout the public API. */
export type Scale = "linear" | "log" | "mel" | "hybrid" | "speech";
export type WindowName = "hann" | "hamming" | "blackman" | "rectangular";
export interface AnalyzerOptions {
  sampleRate: number;
  fftSize?: number;
  hop?: number;
  hopMs?: number;
  window?: WindowName;
  preEmphasis?: number;
  nyquist?: boolean;
  waveHop?: number;
  seconds?: number;
}
export type AudioFormat = Required<Omit<AnalyzerOptions, "hopMs">>;
export function audioFormat(options: AnalyzerOptions): AudioFormat {
  const {
    sampleRate,
    fftSize = 1024,
    hop = Math.max(1, Math.round((sampleRate * (options.hopMs ?? 20)) / 1000)),
    window = "hann",
    preEmphasis = 0,
    nyquist = true,
    waveHop = Math.max(1, Math.round(sampleRate / 500)),
    seconds = 120,
  } = options;
  if (
    ![sampleRate, fftSize, hop, waveHop].every((n) => Number.isSafeInteger(n) && n > 0) ||
    fftSize < 4 ||
    fftSize > 65536 ||
    (fftSize & (fftSize - 1)) !== 0 ||
    (options.hop !== undefined && options.hopMs !== undefined) ||
    (options.hopMs !== undefined && !(options.hopMs > 0)) ||
    !["hann", "hamming", "blackman", "rectangular"].includes(window) ||
    !(preEmphasis >= 0 && preEmphasis <= 1) ||
    !Number.isSafeInteger(Math.ceil(sampleRate * seconds)) ||
    seconds <= 0
  )
    throw new RangeError("请检查采样率、FFT 长度、帧移和历史时长");
  return {
    sampleRate,
    fftSize,
    hop,
    waveHop,
    seconds,
    window,
    preEmphasis,
    nyquist,
  };
}
/** Rescale the visible log interval, keeping one tenth of its original sub-100 Hz height. */
export function speechAxis(min: number, max: number) {
  const base = Math.log1p(min);
  const span = Math.log1p(max) - base;
  const split = min < 100 && max > 100 ? (Math.log1p(100) - base) / span : 0;
  const knee = split / 10;
  const stretch = (1 - knee) / (1 - split);
  return {
    position(hz: number) {
      const p = (Math.log1p(hz) - base) / span;
      return p <= split ? p / 10 : knee + (p - split) * stretch;
    },
    frequency(p: number) {
      const log = p <= knee ? p * 10 : split + (p - knee) / stretch;
      return Math.expm1(base + span * log);
    },
  };
}
export function frequencyPosition(hz: number, nyquist: number, scale: Scale = "linear") {
  const f = Math.max(0, Math.min(hz, nyquist));
  if (scale === "speech") return speechAxis(0, nyquist).position(f);
  if (scale === "hybrid")
    return nyquist <= 100
      ? f / nyquist
      : f <= 100
        ? f / 1000
        : 0.1 + (0.9 * Math.log(f / 100)) / Math.log(nyquist / 100);
  if (scale === "linear") return f / nyquist;
  const offset = scale === "mel" ? 700 : 1;
  return Math.log1p(f / offset) / Math.log1p(nyquist / offset);
}
export function frequencyAtPosition(value: number, nyquist: number, scale: Scale = "linear") {
  const p = Math.max(0, Math.min(value, 1));
  if (scale === "speech") return speechAxis(0, nyquist).frequency(p);
  if (scale === "hybrid")
    return nyquist <= 100 ? p * nyquist : p <= 0.1 ? p * 1000 : 100 * (nyquist / 100) ** ((p - 0.1) / 0.9);
  if (scale === "linear") return p * nyquist;
  const offset = scale === "mel" ? 700 : 1;
  return offset * Math.expm1(p * Math.log1p(nyquist / offset));
}
export function decodePCM16(bytes: ArrayBuffer, offset = 0) {
  const input = new DataView(bytes, offset);
  if (!input.byteLength || input.byteLength % 2) throw new Error("PCM16 数据不完整");
  return Float32Array.from({ length: input.byteLength / 2 }, (_, i) => input.getInt16(2 * i, true) / 32768);
}
export function measure(samples: Float32Array) {
  let peak = 0,
    power = 0;
  for (const value of samples) {
    peak = Math.max(peak, Math.abs(value));
    power += value * value;
  }
  return {
    peakDB: 20 * Math.log10(Math.max(1e-8, peak)),
    rmsDB: 10 * Math.log10(Math.max(1e-16, power / (samples.length || 1))),
  };
}
