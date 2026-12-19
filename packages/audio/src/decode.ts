export interface DecodedChunk {
  channels: Float32Array[];
  /** Absolute time of the first sample after a seek. */
  start?: number;
  sampleRate: number;
  format: "WAV" | "FLAC" | "MP3";
  duration?: number;
  estimated?: boolean;
}
export type FileSource = Blob | string;
const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes.subarray(0, 4));
class Bytes {
  private buffer: Uint8Array = new Uint8Array();
  private offset = 0;
  private consumed = 0;
  constructor(
    private reader: ReadableStreamDefaultReader<Uint8Array>,
    readonly size?: number,
    private reopen?: (at: number) => Promise<ReadableStreamDefaultReader<Uint8Array> | undefined>,
  ) {}
  async take(count: number, partial = false) {
    const result = new Uint8Array(count);
    let written = 0;
    while (written < count) {
      if (this.offset === this.buffer.length) {
        const next = await this.reader.read();
        if (next.done) {
          if (partial) return result.subarray(0, written);
          throw new Error("音频数据提前结束");
        }
        this.buffer = next.value;
        this.offset = 0;
      }
      const length = Math.min(count - written, this.buffer.length - this.offset);
      result.set(this.buffer.subarray(this.offset, this.offset + length), written);
      this.offset += length;
      written += length;
      this.consumed += length;
    }
    return result;
  }
  async seekForward(count: number) {
    if (!count) return;
    const next = await this.reopen?.(this.consumed + count);
    if (!next) return this.skip(count);
    this.reader = next;
    this.consumed += count;
    this.buffer = new Uint8Array();
    this.offset = 0;
  }
  async skip(count: number) {
    while (count > 0) {
      const chunk = Math.min(count, 65536);
      await this.take(chunk);
      count -= chunk;
    }
  }
}

async function* wave(reader: Bytes, rf64: boolean, startAt: number): AsyncGenerator<DecodedChunk> {
  if (ascii((await reader.take(8)).subarray(4)) !== "WAVE") throw new Error("WAV 文件头无效");
  let channelCount = 0,
    sampleRate = 0,
    align = 0,
    bits = 0,
    encoding = 0,
    largeSize = 0;
  for (;;) {
    const head = await reader.take(8);
    const id = ascii(head);
    const size = new DataView(head.buffer).getUint32(4, true);
    if (id === "ds64" && rf64 && size >= 28) {
      largeSize = Number(new DataView((await reader.take(28)).buffer).getBigUint64(8, true));
      await reader.skip(size - 28);
    } else if (id === "fmt " && size >= 16) {
      const length = Math.min(size, 40);
      const fmt = new DataView((await reader.take(length)).buffer);
      encoding = fmt.getUint16(0, true);
      if (encoding === 65534 && size >= 40) encoding = fmt.getUint16(24, true);
      channelCount = fmt.getUint16(2, true);
      sampleRate = fmt.getUint32(4, true);
      align = fmt.getUint16(12, true);
      bits = fmt.getUint16(14, true);
      if (
        channelCount < 1 ||
        channelCount > 8 ||
        sampleRate < 1000 ||
        sampleRate > 384000 ||
        align !== (channelCount * bits) / 8 ||
        !((encoding === 1 && [16, 24, 32].includes(bits)) || (encoding === 3 && bits === 32))
      )
        throw new Error("仅支持 PCM16/24/32 或浮点 WAV（最多八声道）");
      await reader.skip(size - length);
    } else if (id === "data") {
      let remaining = rf64 && size === 0xffffffff ? largeSize : size;
      if (!align || !Number.isSafeInteger(remaining) || !remaining || remaining % align)
        throw new Error("WAV 数据长度无效");
      const duration = remaining / align / sampleRate;
      const skip = Math.min(remaining / align - 1, Math.floor(startAt * sampleRate));
      await reader.seekForward(skip * align);
      remaining -= skip * align;
      let frame = skip;
      while (remaining > 0) {
        const count = Math.min(Math.ceil(sampleRate / 5), remaining / align);
        const data = new DataView((await reader.take(count * align)).buffer);
        const channels = Array.from({ length: channelCount }, () => new Float32Array(count));
        let offset = 0;
        for (let i = 0; i < count; i++)
          for (const channel of channels) {
            if (encoding === 3) channel[i] = data.getFloat32(offset, true);
            else if (bits === 16) channel[i] = data.getInt16(offset, true) / 32768;
            else if (bits === 24)
              channel[i] = (data.getUint16(offset, true) + 65536 * data.getInt8(offset + 2)) / 8388608;
            else channel[i] = data.getInt32(offset, true) / 2147483648;
            offset += bits / 8;
          }
        remaining -= count * align;
        yield { channels, sampleRate, format: "WAV", duration, start: frame / sampleRate };
        frame += count;
      }
      return;
    } else await reader.skip(size);
    if (size % 2) await reader.skip(1);
  }
}

/** Pulling the next chunk is the only operation that advances the decoder. */
export async function* decodeAudioStream(
  source: FileSource,
  signal?: AbortSignal,
  startAt = 0,
): AsyncGenerator<DecodedChunk> {
  signal?.throwIfAborted();
  if (!Number.isFinite(startAt) || startAt < 0) throw new RangeError("无效的起始时间");
  const response = typeof source === "string" ? await fetch(source, { signal }) : null;
  if (response && !response.ok) throw new Error("音频请求失败（" + response.status + "）");
  const body = source instanceof Blob ? source.stream() : response?.body;
  if (!body) throw new Error("没有可读的音频数据");
  let stream: ReadableStreamDefaultReader<Uint8Array> = body.getReader();
  const cancel = () => {
    void stream.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const reader = new Bytes(
    stream,
    source instanceof Blob ? source.size : Number(response?.headers.get("content-length")) || undefined,
    async (at) => {
      let next: ReadableStream<Uint8Array> | null;
      if (source instanceof Blob) next = source.slice(at).stream();
      else {
        if (response?.headers.get("accept-ranges") !== "bytes") return;
        const partial = await fetch(source, { signal, headers: { Range: "bytes=" + at + "-" } });
        if (
          partial.status !== 206 ||
          !partial.headers.get("content-range")?.startsWith("bytes " + at + "-")
        ) {
          await partial.body?.cancel();
          return;
        }
        next = partial.body;
      }
      if (!next) return;
      cancel();
      stream.releaseLock();
      stream = next.getReader();
      return stream;
    },
  );
  try {
    const header = await reader.take(4);
    const id = ascii(header);
    if (id === "RIFF" || id === "RF64") {
      yield* wave(reader, id === "RF64", startAt);
      return;
    }
    const flac = id === "fLaC";
    if (!flac && !id.startsWith("ID3") && !(header[0] === 255 && (header[1] & 224) === 224))
      throw new Error("请选择 WAV、FLAC 或 MP3 文件");
    const codec = flac
      ? new (await import("@wasm-audio-decoders/flac")).FLACDecoder()
      : new (await import("mpg123-decoder")).MPEGDecoder();
    try {
      await codec.ready;
      let chunk = header,
        total = 0,
        read = 0;
      let duration: number | undefined;
      for (;;) {
        signal?.throwIfAborted();
        if (!chunk.length && !("flush" in codec)) break;
        const decoded = chunk.length
          ? await codec.decode(chunk)
          : await ("flush" in codec ? codec.flush() : undefined);
        read += chunk.length;
        if (decoded?.errors.length) throw new Error("音频解码失败，请检查文件完整性");
        if (decoded?.samplesDecoded) {
          const { sampleRate, channelData, samplesDecoded } = decoded;
          total += samplesDecoded;
          if (!flac && reader.size) duration = ((total / sampleRate) * reader.size) / read;
          const base = total - samplesDecoded;
          const skip = Math.max(0, Math.floor(startAt * sampleRate) - base);
          for (let i = skip; i < samplesDecoded; i += Math.ceil(sampleRate / 5)) {
            const channels = channelData.map((channel) => channel.slice(i, i + Math.ceil(sampleRate / 5)));
            yield {
              channels,
              start: (base + i) / sampleRate,
              sampleRate,
              format: flac ? "FLAC" : "MP3",
              duration,
              estimated: !flac,
            };
          }
        }
        if (!chunk.length) break;
        chunk = await reader.take(4096, true);
        if (flac && read === 4 && chunk.length >= 22) {
          const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          const rate = view.getUint32(14) >>> 12;
          const frames = (view.getUint8(17) & 15) * 2 ** 32 + view.getUint32(18);
          if (rate && frames) duration = frames / rate;
        }
      }
      if (!total) throw new Error("文件中没有可播放的音频");
    } finally {
      codec.free();
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    await stream.cancel().catch(() => {});
    stream.releaseLock();
  }
}
