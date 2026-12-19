export interface CapturePacket {
  samples: Float32Array | Int16Array;
  startSample: number;
  start: number;
  sampleRate: number;
  final: boolean;
}

// Windowed sinc, cached per rational phase. Keep the lookahead across worklet messages.
export class Packetizer {
  private input = new Float32Array();
  private base = 0;
  private written = 0;
  private used = 0;
  private buffer: Float32Array;
  private radius: number;
  private kernels = new Map<number, Float64Array>();
  constructor(
    private from: number,
    private to: number,
    private size: number,
    private int16: boolean,
    private send: (packet: CapturePacket) => void,
  ) {
    if (
      ![from, to, size].every((n) => Number.isSafeInteger(n) && n > 0) ||
      size > to * 60 ||
      to > 384000 ||
      from / to > 64
    )
      throw new RangeError("无效采样率或分包大小");
    this.radius = from === to ? 0 : Math.ceil(24 * Math.max(1, from / to));
    this.buffer = new Float32Array(size);
  }
  private kernel(phase: number) {
    const cached = this.kernels.get(phase);
    if (cached) return cached;
    const cutoff = Math.min(1, this.to / this.from) * 0.94;
    const r = this.radius;
    let sum = 0;
    const kernel = Float64Array.from({ length: r * 2 }, (_, i) => {
      const x = i - r + 1 - phase / this.to;
      const a = Math.PI * x * cutoff;
      const v = (a ? Math.sin(a) / a : 1) * (0.5 + 0.5 * Math.cos((Math.PI * x) / r));
      sum += v;
      return v;
    });
    for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
    if (this.kernels.size < 1024) this.kernels.set(phase, kernel);
    return kernel;
  }
  push(samples: Float32Array, final = false, flush = final) {
    const data = new Float32Array(this.input.length + samples.length);
    data.set(this.input);
    data.set(samples, this.input.length);
    const end = this.base + data.length;
    while (this.written < Math.round((end * this.to) / this.from)) {
      const numerator = this.written * this.from;
      const pos = Math.floor(numerator / this.to);
      if (!flush && pos + this.radius >= end) break;
      let value = 0;
      if (this.radius) {
        const k = this.kernel(numerator % this.to);
        for (let i = 0; i < k.length; i++) value += k[i] * (data[pos - this.base - this.radius + 1 + i] ?? 0);
      } else value = data[pos - this.base];
      this.buffer[this.used++] = value;
      this.written++;
      if (this.used === this.size) this.emit(false);
    }
    const keep = Math.max(this.base, Math.floor((this.written * this.from) / this.to) - this.radius);
    this.input = data.slice(keep - this.base);
    this.base = keep;
    if (flush) this.emit(final);
  }
  private emit(final = false) {
    if (!this.used && !final) return;
    const startSample = this.written - this.used;
    const block = this.buffer.slice(0, this.used);
    this.used = 0;
    const samples = this.int16
      ? Int16Array.from(block, (v) => Math.min(32767, Math.max(-32768, Math.round(v * 32768))))
      : block;
    this.send({
      samples,
      startSample,
      start: startSample / this.to,
      sampleRate: this.to,
      final,
    });
  }
}
