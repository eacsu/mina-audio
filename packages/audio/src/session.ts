import { AudioHistory, historyBytes } from "./history.js";
import type { SpectrumBlock } from "./analyzer.js";
import { audioFormat, type AnalyzerOptions } from "./format.js";
import { openAnalyzer, type AnalyzerPort } from "./pool.js";
import type { Backend } from "./wasm.js";

export type StreamPCM = Float32Array | Int16Array | Uint8Array;
interface Pending {
  samples: Float32Array;
  start: number;
  resolve: (consumed: boolean) => void;
  reject: (reason: unknown) => void;
}
export interface SessionOptions extends AnalyzerOptions {
  backend?: Backend;
  worker?: boolean;
  mode?: "live" | "file" | "summary";
  replay?: "int16" | "float32" | false;
}
export function estimateSessionBytes(options: SessionOptions) {
  const format = audioFormat(options);
  const pcm = options.mode === "summary" || options.replay === false ? 0 : options.replay === "int16" ? 2 : 4;
  return historyBytes(format) + Math.ceil(format.sampleRate * format.seconds) * pcm;
}

/** Audio clock and PCM remain on the host. Only owned copies are transferred. */
export class AudioSession {
  readonly history: AudioHistory;
  private pcm?: Int16Array | Float32Array;
  private cursor = 0;
  private odd?: number;
  private end?: number;
  private pending = 0;
  private closed = false;
  private queue: Pending[] = [];
  private busy = false;
  private epoch = 0;
  droppedSamples = 0;
  analysisMs = 0;
  constructor(
    private options: SessionOptions,
    private port?: AnalyzerPort,
  ) {
    this.history = new AudioHistory(options);
    const { sampleRate, seconds } = this.history.format;
    if (options.mode !== "summary" && options.replay !== false) {
      const length = Math.ceil(sampleRate * seconds);
      this.pcm = options.replay === "int16" ? new Int16Array(length) : new Float32Array(length);
    }
  }
  get backend() {
    return this.port?.backend ?? "summary";
  }
  get bytes() {
    return this.history.bytes + (this.pcm?.byteLength ?? 0);
  }
  get queuedSeconds() {
    return this.pending / this.history.format.sampleRate;
  }
  private decode(input: StreamPCM) {
    if (input instanceof Float32Array) {
      if (!input.every(Number.isFinite)) throw new RangeError("PCM 包含无效采样");
      if (this.pcm instanceof Int16Array) throw new RangeError("Float32 输入需使用 float32 回听缓存");
      return input.slice();
    }
    if (input instanceof Int16Array) {
      const output = new Float32Array(input.length);
      for (let i = 0; i < input.length; i++) output[i] = input[i] / 32768;
      return output;
    }
    const bytes = new Uint8Array(input.length + (this.odd === undefined ? 0 : 1));
    if (this.odd !== undefined) bytes[0] = this.odd;
    bytes.set(input, bytes.length - input.length);
    this.odd = bytes.length % 2 ? bytes.at(-1) : undefined;
    const data = new DataView(bytes.buffer);
    const output = new Float32Array(Math.floor(bytes.length / 2));
    for (let i = 0; i < output.length; i++) output[i] = data.getInt16(i * 2, true) / 32768;
    return output;
  }
  private remember(samples: Float32Array, start: number) {
    const pcm = this.pcm;
    if (!pcm) return;
    const history = this.history;
    const gap =
      history.end > history.start
        ? Math.min(pcm.length, Math.max(0, Math.round((start - history.end) * history.format.sampleRate)))
        : 0;
    for (let i = 0; i < gap; i++) pcm[this.cursor++ % pcm.length] = 0;
    const factor = pcm instanceof Int16Array ? 32768 : 1;
    for (let i = 0; i < samples.length; i++) pcm[this.cursor++ % pcm.length] = samples[i] * factor;
  }
  private discard() {
    const job = this.queue.shift()!;
    this.pending -= job.samples.length;
    this.droppedSamples += job.samples.length;
    job.resolve(false);
  }
  private async drain(port: AnalyzerPort) {
    if (this.busy) return;
    this.busy = true;
    const epoch = this.epoch;
    while (this.queue.length) {
      const job = this.queue.shift()!;
      this.pending -= job.samples.length;
      try {
        const { block, ms } = await port.process(job.samples.slice(), job.start);
        if (epoch !== this.epoch) {
          job.resolve(false);
          return;
        }
        this.analysisMs = ms;
        this.remember(job.samples, job.start);
        this.history.appendBlock(block);
        job.resolve(true);
      } catch (error) {
        if (epoch !== this.epoch) {
          job.resolve(false);
          return;
        }
        job.reject(error);
      }
    }
    this.busy = false;
  }
  append(input: StreamPCM, start = this.end ?? 0): Promise<boolean> {
    if (this.closed || !this.port) throw new Error("PCM 会话不可用");
    if (this.options.mode === "file" && this.queue.length >= 2)
      throw new Error("请等待前一批文件音频处理完成");
    const rate = this.history.format.sampleRate;
    const delta = Math.round((start - (this.end ?? start)) * rate);
    if (!Number.isFinite(start) || delta < 0) throw new RangeError("请在时间戳倒退前重置会话");
    if (delta) this.odd = undefined;
    if (this.odd !== undefined && !(input instanceof Uint8Array))
      throw new RangeError("请先补齐上一包 PCM16 字节");
    const samples = this.decode(input);
    this.end = start + samples.length / rate;
    if (!samples.length) return Promise.resolve(true);
    if (this.options.mode !== "file") {
      while (this.queue.length && (this.pending + samples.length > rate * 0.25 || this.queue.length >= 256))
        this.discard();
    }
    this.pending += samples.length;
    const job = new Promise<boolean>((resolve, reject) =>
      this.queue.push({ samples, start, resolve, reject }),
    );
    void this.drain(this.port);
    return job;
  }
  appendSummary(block: SpectrumBlock, range?: readonly [number, number]) {
    if (this.closed || this.options.mode !== "summary") throw new Error("请使用摘要会话");
    this.history.appendBlock(block, range);
  }
  replay(start: number, end: number) {
    const pcm = this.pcm;
    const {
      start: oldest,
      end: latest,
      format: { sampleRate },
    } = this.history;
    if (!pcm || this.closed) throw new Error("没有可回听的 PCM");
    if (!(end > start && start >= oldest - 1e-8 && end <= latest + 1e-8))
      throw new RangeError("选区已过期或尚未接收");
    const first = this.cursor - Math.round((latest - start) * sampleRate);
    const last = this.cursor - Math.round((latest - end) * sampleRate);
    const output = new Float32Array(last - first);
    const divisor = pcm instanceof Int16Array ? 32768 : 1;
    for (let i = 0; i < output.length; i++) output[i] = pcm[(first + i) % pcm.length] / divisor;
    return output;
  }
  async reset() {
    if (this.closed) throw new Error("会话已关闭");
    const epoch = ++this.epoch;
    while (this.queue.length) this.discard();
    this.busy = false;
    this.port?.dispose();
    this.port = undefined;
    this.odd = this.end = undefined;
    this.droppedSamples = this.cursor = this.pending = 0;
    this.history.clear();
    if (this.options.mode !== "summary") {
      const port = await openAnalyzer(
        this.history.format,
        this.options.backend ?? "auto",
        this.options.worker !== false,
      );
      if (epoch !== this.epoch || this.closed) port.dispose();
      else this.port = port;
    }
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.epoch++;
    while (this.queue.length) this.discard();
    this.port?.dispose();
    this.pcm = undefined;
  }
}
export async function createAudioSession(options: SessionOptions) {
  if (estimateSessionBytes(options) > 128 * 1024 * 1024)
    throw new RangeError("单路缓存超过 128 MiB，请缩短历史或增大帧移");
  const port =
    options.mode === "summary"
      ? undefined
      : await openAnalyzer(audioFormat(options), options.backend ?? "auto", options.worker !== false);
  return new AudioSession(options, port);
}
