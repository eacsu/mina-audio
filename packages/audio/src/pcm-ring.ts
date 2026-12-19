/** Absolute sample indices keep replay independent of the analysis worker's cursor. */
export class PcmRing {
  private data: Int16Array | Float32Array;
  private valid: { start: number; end: number }[] = [];
  private high = 0;
  private low = Infinity;
  constructor(
    private rate: number,
    private capacity: number,
    int16: boolean,
  ) {
    this.data = int16 ? new Int16Array(capacity) : new Float32Array(capacity);
  }
  get int16() {
    return this.data instanceof Int16Array;
  }
  get byteLength() {
    return this.data.byteLength;
  }
  get start() {
    return Number.isFinite(this.low) ? this.low / this.rate : 0;
  }
  get end() {
    return this.high / this.rate;
  }
  get intervals() {
    return this.valid.map(({ start, end }) => ({
      start: start / this.rate,
      end: end / this.rate,
    }));
  }
  clear() {
    this.high = 0;
    this.low = Infinity;
    this.valid = [];
  }
  write(samples: Float32Array, seconds: number) {
    const first = Math.round(seconds * this.rate),
      last = first + samples.length;
    const floor = Math.max(this.high, last) - this.capacity;
    if (last <= floor) return false;
    let start = Math.max(first, floor),
      end = last;
    const factor = this.int16 ? 32768 : 1;
    for (let i = start; i < end; i++)
      this.data[((i % this.capacity) + this.capacity) % this.capacity] = samples[i - first] * factor;
    this.low = Math.max(floor, Math.min(this.low, first));
    this.high = Math.max(last, this.high);
    while (this.valid.length && this.valid[0].end <= floor) this.valid.shift();
    if (this.valid.length) this.valid[0].start = Math.max(floor, this.valid[0].start);
    let i = this.valid.length;
    while (i && this.valid[i - 1].start > end) i--;
    const stop = i;
    while (i && this.valid[i - 1].end >= start) {
      const old = this.valid[--i];
      start = Math.min(start, old.start);
      end = Math.max(end, old.end);
    }
    this.valid.splice(i, stop - i, { start, end });
    return true;
  }
  read(start: number, end: number) {
    if (!(end > start && start >= this.start - 1e-8 && end <= this.end + 1e-8))
      throw new RangeError("选区已过期或尚未接收");
    const first = Math.round(start * this.rate),
      last = Math.round(end * this.rate);
    const output = new Float32Array(last - first);
    const divisor = this.int16 ? 32768 : 1;
    for (const v of this.valid) {
      if (v.start >= last) break;
      for (let i = Math.max(first, v.start); i < Math.min(last, v.end); i++)
        output[i - first] = this.data[((i % this.capacity) + this.capacity) % this.capacity] / divisor;
    }
    return output;
  }
}
