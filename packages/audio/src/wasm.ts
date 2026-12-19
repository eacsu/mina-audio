import { binCount, fftPlan, jsTransform, type Transform } from "./fft.js";
import { audioFormat, type AnalyzerOptions, type AudioFormat } from "./format.js";
export type Backend = "auto" | "wasm" | "js";
type Kernel = {
  memory: WebAssembly.Memory;
  base: () => number;
  analyze: (
    size: number,
    hop: number,
    bins: number,
    gain: number,
    input: number,
    frames: number,
    output: number,
  ) => void;
};

let compiled: Promise<WebAssembly.Module> | undefined;
async function load() {
  const response = await fetch(new URL("./spectrum.wasm", import.meta.url));
  if (!response.ok) throw new Error("无法加载 SIMD 模块");
  return WebAssembly.compile(await response.arrayBuffer());
}

async function simd(format: AudioFormat, module?: WebAssembly.Module): Promise<Transform> {
  const binary =
    module ??
    (await (compiled ??= load().catch((error) => {
      compiled = undefined;
      throw error;
    })));
  const instance = await WebAssembly.instantiate(binary, {
    env: {
      abort() {
        throw new Error("SIMD 分析失败");
      },
    },
  });
  const kernel = instance.exports as unknown as Kernel;
  const { fftSize: n, hop } = format;
  const bins = binCount(format);
  const base = kernel.base(),
    input = base + 24 * n;
  const { window, reversed, cos, sin, gain } = fftPlan(n, format.window);
  const memory = kernel.memory;
  function reserve(size: number) {
    if (size > memory.buffer.byteLength) memory.grow(Math.ceil((size - memory.buffer.byteLength) / 65536));
  }
  reserve(input);
  new Float32Array(memory.buffer, base, n).set(window);
  new Uint32Array(memory.buffer, base + 4 * n, n).set(reversed);
  new Float32Array(memory.buffer, base + 8 * n, n).set(cos);
  new Float32Array(memory.buffer, base + 12 * n, n).set(sin);
  return {
    backend: "wasm",
    run(samples, frames, values) {
      if (
        !Number.isSafeInteger(frames) ||
        frames < 0 ||
        samples.length < (frames - 1) * hop + n ||
        values.length < frames * bins
      )
        throw new RangeError("无效的 SIMD 批次");
      const output = input + samples.byteLength;
      reserve(output + frames * bins);
      new Float32Array(memory.buffer, input, samples.length).set(samples);
      kernel.analyze(n, hop, bins, gain, input, frames, output);
      values.set(new Uint8Array(memory.buffer, output, frames * bins));
    },
  };
}

export async function createTransform(
  options: AnalyzerOptions,
  backend: Backend = "auto",
  module?: WebAssembly.Module,
): Promise<Transform> {
  const format = audioFormat(options);
  if (backend !== "js") {
    try {
      return await simd(format, module);
    } catch (error) {
      if (backend === "wasm") throw error;
    }
  }
  return jsTransform(format);
}
