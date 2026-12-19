import { AudioHistory, type AudioView } from "./history.js";
import type { AnalyzerOptions } from "./format.js";
export type OfflineOptions = Omit<AnalyzerOptions, "seconds">;
/** Offline analysis. The caller decides when to decode a file. */
export function analyze(samples: Float32Array, options: OfflineOptions): AudioView {
  const seconds = samples.length / options.sampleRate;
  const history = new AudioHistory({ ...options, seconds });
  history.append({ samples, start: 0, sampleRate: options.sampleRate });
  return history.view();
}

/** Cooperatively downmix channels and analyze without making a second full copy. */
export async function analyzeAsync(
  input: Float32Array | readonly Float32Array[],
  options: OfflineOptions,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<AudioView> {
  signal?.throwIfAborted();
  const channels = input instanceof Float32Array ? [input] : input;
  const length = channels[0]?.length;
  if (!length || channels.some((channel) => channel.length !== length))
    throw new RangeError("请提供非空且长度一致的声道");
  const { sampleRate } = options;
  const history = new AudioHistory({ ...options, seconds: length / sampleRate });
  const chunk = Math.min(8192, history.format.hop * 16);
  let deadline = performance.now() + 8;
  for (let i = 0; i < length; i += chunk) {
    const size = Math.min(chunk, length - i);
    const samples = channels.length === 1 ? channels[0].subarray(i, i + size) : new Float32Array(size);
    if (channels.length > 1)
      for (const channel of channels) {
        for (let j = 0; j < size; j++) samples[j] += channel[i + j] / channels.length;
      }
    history.append({ start: i / sampleRate, sampleRate, samples });
    if (performance.now() >= deadline) {
      if (i + size < length) onProgress?.((i + size) / length);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      deadline = performance.now() + 8;
    }
  }
  onProgress?.(1);
  return history.view();
}
