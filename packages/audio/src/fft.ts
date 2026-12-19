import { audioFormat, type AudioFormat, type WindowName } from "./format.js";

export const floorDB = -120;
export const toByte = (db: number) =>
  Math.round(Math.max(0, Math.min(255, ((db - floorDB) * 255) / -floorDB)));
export const toDB = (value: number) => floorDB - (value * floorDB) / 255;
export const binCount = (format: AudioFormat) => format.fftSize / 2 + Number(format.nyquist);

export interface Transform {
  backend: "js" | "wasm";
  run(input: Float32Array, frames: number, output: Uint8Array): void;
}

/** The same periodic window, gain and butterfly ordering are used by both backends. */
export function fftPlan(size: number, name: WindowName) {
  const window = new Float32Array(size);
  const reversed = new Uint32Array(size);
  const cos = new Float32Array(size);
  const sin = new Float32Array(size);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const angle = (2 * Math.PI * i) / size;
    switch (name) {
      case "hann":
        window[i] = 0.5 - 0.5 * Math.cos(angle);
        break;
      case "hamming":
        window[i] = 0.54 - 0.46 * Math.cos(angle);
        break;
      case "blackman":
        window[i] = 0.42 - 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle);
        break;
      case "rectangular":
        window[i] = 1;
        break;
    }
    sum += window[i];
    reversed[i] = (reversed[i >> 1] >> 1) | (((i & 1) * size) / 2);
  }
  for (let half = 1; half < size; half *= 2) {
    for (let j = 0; j < half; j++) {
      cos[half + j] = Math.cos((Math.PI * j) / half);
      sin[half + j] = -Math.sin((Math.PI * j) / half);
    }
  }
  return { window, reversed, cos, sin, gain: 2 / sum };
}

function createFFT(size: number, name: WindowName) {
  const { window, reversed, cos, sin, gain } = fftPlan(size, name);
  const real = new Float32Array(size),
    imag = new Float32Array(size);
  return (
    input: Float32Array,
    start: number,
    output: Uint8Array | Float32Array,
    offset: number,
    bins: number,
  ) => {
    imag.fill(0);
    for (let i = 0; i < size; i++) real[reversed[i]] = input[start + i] * window[i];
    for (let half = 1; half < size; half *= 2) {
      for (let base = 0; base < size; base += 2 * half) {
        for (let j = 0; j < half; j++) {
          const left = base + j,
            right = left + half;
          const c = cos[half + j],
            s = sin[half + j];
          const x = real[right] * c - imag[right] * s;
          const y = real[right] * s + imag[right] * c;
          real[right] = real[left] - x;
          imag[right] = imag[left] - y;
          real[left] += x;
          imag[left] += y;
        }
      }
    }
    for (let i = 0; i < bins; i++) {
      const factor = i === 0 || i === size / 2 ? gain / 2 : gain;
      const power = (real[i] * real[i] + imag[i] * imag[i]) * factor * factor;
      const db = 10 * Math.log10(Math.max(1e-16, power));
      output[offset + i] = output instanceof Uint8Array ? toByte(db) : db;
    }
  };
}

export function jsTransform(format: AudioFormat): Transform {
  const fft = createFFT(format.fftSize, format.window);
  const bins = binCount(format);
  return {
    backend: "js",
    run(input, frames, output) {
      if (
        !Number.isSafeInteger(frames) ||
        frames < 0 ||
        input.length < (frames - 1) * format.hop + format.fftSize ||
        output.length < frames * bins
      )
        throw new RangeError("无效的 FFT 批次");
      for (let i = 0; i < frames; i++) fft(input, i * format.hop, output, i * bins, bins);
    },
  };
}

export function createSpectrum(size = 1024, window: WindowName = "hann") {
  audioFormat({ sampleRate: 1, fftSize: size, window });
  const fft = createFFT(size, window);
  const rotated = new Float32Array(size);
  return (samples: Float32Array, offset = 0) => {
    if (samples.length !== size || !Number.isInteger(offset) || offset < 0 || offset >= size)
      throw new RangeError("无效的频谱分析窗");
    if (offset) {
      rotated.set(samples.subarray(offset));
      rotated.set(samples.subarray(0, offset), size - offset);
    }
    const output = new Float32Array(size / 2 + 1);
    fft(offset ? rotated : samples, 0, output, 0, output.length);
    return output;
  };
}
