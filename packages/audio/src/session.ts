import { PcmRing } from "./pcm-ring.js";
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
  analysisPolicy?: "realtime" | "lossless";
  maxQueuedSeconds?: number;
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
  private pcm?: PcmRing;
  get pcmStart() {
    return this.pcm?.start ?? this.history.start;
  }
  get pcmEnd() {
    return this.pcm?.end ?? this.history.end;
  }
  get available() {
    return this.pcm?.intervals ?? [];
  }
  private odd?: number;
  private end?: number;
  private pending = 0;
  private closed = false;
  private queue: Pending[] = [];
  private busy = false;
  private repair = false;
  private idle = new Set<{ resolve: () => void; reject: (e: unknown) => void }>();
  overflowed = false;
  get queueLength() {
    return this.queue.length;
  }
  drain(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve, reject) => this.idle.add({ resolve, reject }));
  }
  private settle(error?: unknown) {
    for (const waiter of this.idle) error ? waiter.reject(error) : waiter.resolve();
    this.idle.clear();
  }
  private capacity(count: number) {
    if (this.options.analysisPolicy !== "lossless") return;
    if (
      this.pending + count > this.history.format.sampleRate * (this.options.maxQueuedSeconds ?? 5) ||
      this.queue.length >= 256
    ) {
      this.overflowed = true;
      throw new RangeError("无损分析队列已满，请等待 drain() 或减小分包");
    }
  }
  appendPCM({
    samples,
    startSample,
    sampleRate,
  }: {
    samples: Int16Array | Float32Array;
    startSample: number;
    sampleRate: number;
  }): Promise<boolean> {
    if (
      sampleRate !== this.history.format.sampleRate ||
      !Number.isSafeInteger(startSample) ||
      startSample < 0
    )
      throw new RangeError("采样率或样本位置无效");
    const start = startSample / sampleRate;
    if (startSample >= Math.round((this.end ?? 0) * sampleRate)) return this.append(samples, start);
    if (this.closed || !this.port || !this.pcm || this.odd !== undefined)
      throw new Error("回填需要完整的 PCM 回听缓存");
    this.capacity(samples.length);
    if (!samples.length || !this.pcm.write(this.decode(samples), start)) return Promise.resolve(false);
    this.end = this.pcm.end;
    this.repair = true;
    void this.processQueue(this.port);
    return this.drain().then(() => true);
  }
  // Coalesce late packets. Build replacement blocks off-screen, keeping the previous plot visible.
  private async rebuild(port: AnalyzerPort, epoch: number) {
    const pcm = this.pcm!;
    const blocks: SpectrumBlock[] = [];
    const rate = this.history.format.sampleRate;
    const snapshot = pcm.read(pcm.start, pcm.end);
    const base = Math.round(pcm.start * rate);
    for (const { start, end } of pcm.intervals) {
      const last = Math.round(end * rate) - base;
      for (let i = Math.round(start * rate) - base; i < last; i += rate) {
        const result = await port.process(snapshot.slice(i, Math.min(last, i + rate)), (base + i) / rate);
        if (epoch !== this.epoch) return;
        blocks.push(result.block);
      }
    }
    this.history.clear();
    for (const block of blocks) this.history.appendBlock(block);
  }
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
      this.pcm = new PcmRing(sampleRate, length, options.replay === "int16");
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
      if (this.pcm?.int16) throw new RangeError("Float32 输入需使用 float32 回听缓存");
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
  private discard() {
    const job = this.queue.shift()!;
    this.pending -= job.samples.length;
    this.droppedSamples += job.samples.length;
    job.resolve(false);
  }
  private async processQueue(port: AnalyzerPort) {
    if (this.busy) return;
    this.busy = true;
    const epoch = this.epoch;
    let failure: unknown;
    while (this.queue.length || this.repair) {
      if (!this.queue.length) {
        this.repair = false;
        try {
          await this.rebuild(port, epoch);
        } catch (error) {
          failure = error;
        }
        if (epoch !== this.epoch) return;
        continue;
      }
      const job = this.queue.shift()!;
      this.pending -= job.samples.length;
      try {
        const { block, ms } = await port.process(job.samples.slice(), job.start);
        if (epoch !== this.epoch) {
          job.resolve(false);
          return;
        }
        this.analysisMs = ms;

        this.history.appendBlock(block);
        job.resolve(true);
      } catch (error) {
        if (epoch !== this.epoch) {
          job.resolve(false);
          return;
        }
        failure = error;
        job.reject(error);
      }
    }
    this.busy = false;
    this.settle(failure);
  }
  append(input: StreamPCM, start = this.end ?? 0): Promise<boolean> {
    if (this.closed || !this.port) throw new Error("PCM 会话不可用");
    if (this.options.mode === "file" && this.queue.length >= 2)
      throw new Error("请等待前一批文件音频处理完成");
    const rate = this.history.format.sampleRate;
    const delta = Math.round((start - (this.end ?? start)) * rate);
    if (!Number.isFinite(start) || delta < 0) throw new RangeError("请在时间戳倒退前重置会话");
    this.capacity(
      input instanceof Uint8Array
        ? Math.floor((input.length + (!delta && this.odd !== undefined ? 1 : 0)) / 2)
        : input.length,
    );
    if (delta) this.odd = undefined;
    if (this.odd !== undefined && !(input instanceof Uint8Array))
      throw new RangeError("请先补齐上一包 PCM16 字节");
    const samples = this.decode(input);
    this.end = start + samples.length / rate;
    if (!samples.length) return Promise.resolve(true);
    if (this.options.mode !== "file" && this.options.analysisPolicy !== "lossless") {
      while (
        this.queue.length &&
        (this.pending + samples.length > rate * (this.options.maxQueuedSeconds ?? 0.25) ||
          this.queue.length >= 256)
      )
        this.discard();
    }
    this.pcm?.write(samples, start);
    this.pending += samples.length;
    const job = new Promise<boolean>((resolve, reject) =>
      this.queue.push({ samples, start, resolve, reject }),
    );
    void this.processQueue(this.port);
    return job;
  }
  appendSummary(block: SpectrumBlock, range?: readonly [number, number]) {
    if (this.closed || this.options.mode !== "summary") throw new Error("请使用摘要会话");
    this.history.appendBlock(block, range);
  }
  replay(start: number, end: number) {
    const pcm = this.pcm;
    if (!pcm || this.closed) throw new Error("没有可回听的 PCM");
    return pcm.read(start, end);
  }
  async reset() {
    if (this.closed) throw new Error("会话已关闭");
    const epoch = ++this.epoch;
    this.settle(new DOMException("会话已结束", "AbortError"));
    this.busy = this.repair = this.overflowed = false;
    while (this.queue.length) this.discard();
    this.port?.dispose();
    this.port = undefined;
    this.odd = this.end = undefined;
    this.pcm?.clear();
    this.droppedSamples = this.pending = 0;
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
    this.settle(new DOMException("会话已结束", "AbortError"));
    this.busy = this.repair = this.overflowed = false;
    while (this.queue.length) this.discard();
    this.port?.dispose();
    this.pcm = undefined;
  }
}
export async function createAudioSession(options: SessionOptions) {
  if (
    options.maxQueuedSeconds !== undefined &&
    !(Number.isFinite(options.maxQueuedSeconds) && options.maxQueuedSeconds > 0)
  )
    throw new RangeError("队列时长无效");
  if (estimateSessionBytes(options) > 128 * 1024 * 1024)
    throw new RangeError("单路缓存超过 128 MiB，请缩短历史或增大帧移");
  const port =
    options.mode === "summary"
      ? undefined
      : await openAnalyzer(audioFormat(options), options.backend ?? "auto", options.worker !== false);
  return new AudioSession(options, port);
}
