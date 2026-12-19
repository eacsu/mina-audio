import { PeakIndex } from "./peak-index.js";
import { decodeAudioStream, type FileSource, type DecodedChunk } from "./decode.js";
import { createAudioSession, type SessionOptions, type AudioSession } from "./session.js";
export type FileOptions = Omit<SessionOptions, "mode" | "sampleRate" | "replay"> & {
  peakIndex?: PeakIndex;
  channel?: number | "mix";
  startAt?: number;
  replay?: "float32" | false;
  signal?: AbortSignal;
};

async function* readChunks(
  source: FileSource,
  signal: AbortSignal,
  worker = true,
  startAt = 0,
): AsyncGenerator<DecodedChunk> {
  if (!worker || typeof Worker === "undefined") {
    yield* decodeAudioStream(source, signal, startAt);
    return;
  }
  // Resolve relative URLs against the document before crossing into a module worker.
  if (typeof source === "string") source = new URL(source, location.href).href;
  let decoder: Worker;
  try {
    decoder = new Worker(new URL("./decode-worker.js", import.meta.url), { type: "module" });
  } catch {
    yield* decodeAudioStream(source, signal, startAt);
    return;
  }
  let rejectRead: (error: unknown) => void = () => {};
  const abort = () => {
    decoder.terminate();
    rejectRead(signal.reason);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    let first = true;
    for (;;) {
      signal.throwIfAborted();
      const chunk = await new Promise<DecodedChunk | undefined>((resolve, reject) => {
        rejectRead = reject;
        decoder.onerror = (event) => reject(new Error(event.message || "无法启动音频解码器"));
        decoder.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data.value));
        decoder.postMessage(first ? { source, startAt } : {});
      });
      if (!chunk) return;
      first = false;
      yield chunk;
    }
  } finally {
    signal.removeEventListener("abort", abort);
    decoder.terminate();
  }
}

function channelSamples(channels: Float32Array[], channel: number | "mix" = "mix") {
  if (channel !== "mix") {
    if (!channels[channel]) throw new RangeError("文件没有这个声道");
    return channels[channel];
  }
  if (channels.length === 1) return channels[0];
  const result = new Float32Array(channels[0].length);
  for (const data of channels) for (let i = 0; i < result.length; i++) result[i] += data[i] / channels.length;
  return result;
}

function chunkBytes(chunk: DecodedChunk) {
  return chunk.channels.reduce((n, data) => n + data.byteLength, 0);
}

/** The consumer clock, never network throughput, determines how much to decode. */
export class FileStream {
  readonly peakIndex: PeakIndex;
  readonly session: AudioSession;
  readonly channels: number;
  readonly format: string;
  duration?: number;
  estimated = false;
  // Keep one initial estimate across prefetches and seeks until EOF reveals the exact duration.
  private estimatedDuration?: number;
  get timelineEnd() {
    return Math.max(this.bufferedEnd, (this.estimated ? this.estimatedDuration : this.duration) ?? 0);
  }
  done = false;
  private pending?: Promise<void>;
  private failure?: Error;
  private paused = true;
  private target = 0;
  private decodeTarget = 0;
  private ahead: DecodedChunk[] = [];
  private eof = false;
  private extraBytes = 0;
  get bufferedBytes() {
    return this.extraBytes;
  }
  get bufferedEnd() {
    const last = this.ahead.at(-1);
    return last ? last.start! + last.channels[0].length / last.sampleRate : this.session.history.end;
  }
  get fullyBuffered() {
    return this.eof;
  }
  constructor(
    session: AudioSession,
    first: DecodedChunk,
    private chunks: AsyncGenerator<DecodedChunk>,
    private options: FileOptions,
    private controller: AbortController,
    private input?: FileSource,
  ) {
    this.session = session;
    this.peakIndex = options.peakIndex ?? new PeakIndex();
    this.channels = first.channels.length;
    this.format = first.format;
    this.options.signal?.addEventListener("abort", this.dispose, { once: true });
  }
  private async cachedWindow(options: FileOptions) {
    const start = options.startAt!;
    if (!this.eof || !this.ahead.length || start < this.session.history.end) return;
    let index = this.ahead.length - 1;
    while (index >= 0 && this.ahead[index].start! > start) index--;
    if (index < 0) return;
    const first = this.ahead[index];
    const rest = this.ahead.slice(index + 1);
    const session = await createAudioSession({
      ...options,
      mode: "file",
      sampleRate: first.sampleRate,
      replay: options.replay ?? "float32",
    });
    if (options.signal?.aborted) {
      session.dispose();
      options.signal.throwIfAborted();
    }
    const ctrl = new AbortController();
    const empty = (async function* () {})();
    const file = new FileStream(session, first, empty, options, ctrl, this.input);
    file.ahead = rest;
    file.extraBytes = rest.reduce((sum, chunk) => sum + chunkBytes(chunk), 0);
    file.eof = true;
    file.done = !rest.length;
    file.duration = this.duration;
    try {
      await file.accept(first);
      return file;
    } catch (error) {
      file.dispose();
      throw error;
    }
  }
  async inspect(start: number, end: number, signal: AbortSignal, mode: "detail" | "playback" = "detail") {
    const capacity = this.session.history.format.seconds;
    if (end - start > capacity) throw new Error("所选范围超过回听缓存时长，请缩短选区");
    if (!this.input) throw new Error("无法定位此音源");
    const options = {
      ...this.options,
      seconds: mode === "playback" ? capacity : Math.min(capacity, Math.max(4, end - start + 1)),
      startAt: start,
      signal,
      peakIndex: this.peakIndex,
    };
    const file = (await this.cachedWindow(options)) ?? (await openAudioStream(this.input, options));
    if (file.estimated && this.duration) file.estimatedDuration = this.timelineEnd;
    const h = file.session.history;
    try {
      while (!file.done && h.end + 1e-7 < end) await file.prefetch(h.end, Math.max(0.01, end - h.end));
      file.pause();
      return file;
    } catch (e) {
      file.dispose();
      throw e;
    }
  }
  async accept(chunk: DecodedChunk) {
    this.controller.signal.throwIfAborted();
    if (
      chunk.sampleRate !== this.session.history.format.sampleRate ||
      chunk.channels.length !== this.channels
    )
      throw new Error("音频格式发生变化，请重新打开");
    if (!this.eof) {
      this.estimated = !!chunk.estimated;
      this.duration = chunk.duration;
    }
    const h = this.session.history;
    const start = chunk.start ?? h.end;
    await this.session.append(channelSamples(chunk.channels, this.options.channel), chunk.start);
    this.peakIndex.append(h.range(start, h.end, 0, "wave").peaks);
  }
  // The analysis ring must never evict the playing position. Keep distant PCM
  // separately and move it into the ring as playback advances.
  private async fill() {
    const h = this.session.history;
    while (!this.paused && !this.done) {
      if (h.end < this.target && this.ahead.length) {
        const chunk = this.ahead.shift()!;
        this.extraBytes -= chunkBytes(chunk);
        await this.accept(chunk);
        this.done = this.eof && !this.ahead.length;
        continue;
      }
      if (this.eof || this.bufferedEnd >= this.decodeTarget) return;
      const { value, done } = await this.chunks.next();
      this.controller.signal.throwIfAborted();
      if (done) {
        this.eof = true;
        this.done = !this.ahead.length;
        this.duration = this.bufferedEnd;
        this.estimated = false;
        return;
      }
      if (!this.ahead.length && h.end < this.target) {
        await this.accept(value);
      } else {
        value.start ??= this.bufferedEnd;
        this.extraBytes += chunkBytes(value);
        this.ahead.push(value);
        this.peakIndex.appendSamples(
          channelSamples(value.channels, this.options.channel),
          value.start,
          value.sampleRate,
        );
      }
    }
  }
  prefetch(position: number, ahead = 2) {
    return this.preload(position, Math.min(4.8, ahead, this.session.history.format.seconds / 2));
  }
  /** Decode ahead of the playback clock. Infinity is an explicit opt-in to retaining all remaining PCM. */
  preload(position: number, ahead: number) {
    this.controller.signal.throwIfAborted();
    if (this.failure) return Promise.reject(this.failure);
    const { start, end, format } = this.session.history;
    if (!(position >= start - 1e-6 && position <= end + 1e-6 && ahead > 0))
      throw new RangeError("只能在已缓存的区间定位");
    this.target = position + Math.min(ahead, format.seconds / 2);
    this.decodeTarget = position + ahead;
    this.paused = false;
    return (this.pending ??= this.fill()
      .catch((error) => {
        this.failure = error instanceof Error ? error : new Error(String(error));
        this.paused = true;
        void this.chunks.return(undefined).catch(() => {});
        throw this.failure;
      })
      .finally(() => {
        this.pending = undefined;
      }));
  }
  pause() {
    if (this.estimated) this.estimatedDuration ??= this.duration;
    this.paused = true;
  }
  dispose = () => {
    this.options.signal?.removeEventListener("abort", this.dispose);
    this.paused = true;
    this.controller.abort();
    this.ahead.length = this.extraBytes = 0;
    void this.chunks.return(undefined).catch(() => {});
    this.session.dispose();
  };
}

/** Reports the initial playback buffer only, never the entire download. */
export async function openAudioStream(
  source: FileSource,
  options: FileOptions = {},
  onBuffered?: (fraction: number) => void,
): Promise<FileStream> {
  options.signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  const chunks = readChunks(source, controller.signal, options.worker, options.startAt);
  let session: AudioSession | undefined;
  let file: FileStream | undefined;
  try {
    const first = await chunks.next();
    if (first.done) throw new Error("没有可播放的音频");
    session = await createAudioSession({
      ...options,
      mode: "file",
      sampleRate: first.value.sampleRate,
      replay: options.replay ?? "float32",
    });
    controller.signal.throwIfAborted();
    file = new FileStream(session, first.value, chunks, options, controller, source);
    const start = first.value.start ?? 0;
    const { history } = session;
    const duration = first.value.estimated ? undefined : first.value.duration;
    const target = Math.min(2, history.format.seconds / 2, (duration ?? Infinity) - start);
    const stop =
      onBuffered &&
      history.subscribe(() => {
        const elapsed = history.end - start;
        if (!controller.signal.aborted && elapsed > 0 && elapsed < target) onBuffered(elapsed / target);
      });
    try {
      await file.accept(first.value);
      await file.prefetch(start);
    } finally {
      stop?.();
    }
    file.pause();
    controller.signal.throwIfAborted();
    onBuffered?.(1);
    return file;
  } catch (error) {
    controller.abort();
    file?.dispose();
    session?.dispose();
    await chunks.return(undefined).catch(() => {});
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", abort);
  }
}
