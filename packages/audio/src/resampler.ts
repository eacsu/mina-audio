/** Streaming linear interpolation. Keep phase in integer clock units and
 * defer the fractional tail until the next chunk provides its right sample. */
export class StreamResampler {
  private phase = 0;
  private previous = 0;

  reset() {
    this.phase = this.previous = 0;
  }

  convert(samples: Float32Array, inputRate: number, outputRate: number) {
    const count = Math.max(0, Math.floor(((samples.length - 1) * outputRate - this.phase) / inputRate) + 1);
    const pcm = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const index = Math.floor(this.phase / outputRate);
      const fraction = (this.phase - index * outputRate) / outputRate;
      const left = index < 0 ? this.previous : samples[index];
      pcm[i] = fraction ? left + (samples[index + 1] - left) * fraction : left;
      this.phase += inputRate;
    }
    this.phase -= samples.length * outputRate;
    this.previous = samples[samples.length - 1];
    return pcm;
  }
}
