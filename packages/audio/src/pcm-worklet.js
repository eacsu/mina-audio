// Bounded mono jitter buffer. Drop the oldest samples on overflow.
class PCMOutput extends AudioWorkletProcessor {
  constructor({ processorOptions: { latency, capacity } }) {
    super();
    this.samples = new Float32Array(Math.ceil(capacity * sampleRate));
    this.threshold = Math.ceil(latency * sampleRate);
    this.read = this.write = 0;
    this.started = false;
    this.port.onmessage = ({ data }) => {
      if (data.reset) {
        this.read = this.write = 0;
        this.started = false;
      }
      if (!data.pcm) return;
      for (const sample of data.pcm) this.samples[this.write++ % this.samples.length] = sample;
      this.read = Math.max(this.read, this.write - this.samples.length);
    };
  }
  process(_, outputs) {
    const out = outputs[0][0];
    if (this.write - this.read >= this.threshold) this.started = true;
    if (!this.started) return true;
    for (let i = 0; i < out.length; i++) {
      if (this.read === this.write) {
        this.started = false;
        break;
      }
      out[i] = this.samples[this.read++ % this.samples.length];
    }
    return true;
  }
}
registerProcessor("mina-pcm-output", PCMOutput);

// A sink with no audio output. Monitoring requires a separate, explicit user action.
class PCMInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new Float32Array(Math.round(sampleRate / 50));
    this.used = 0;
    this.origin = undefined;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) {
      this.used = 0;
      return true;
    }
    this.origin ??= currentFrame;
    for (let i = 0; i < channel.length; i++) {
      this.packet[this.used++] = channel[i];
      if (this.used === this.packet.length) {
        const samples = this.packet;
        const start = (currentFrame + i + 1 - this.used - this.origin) / sampleRate;
        this.packet = new Float32Array(this.used);
        this.used = 0;
        this.port.postMessage({ samples, start, sampleRate }, [samples.buffer]);
      }
    }
    return true;
  }
}
registerProcessor("mina-pcm-input", PCMInput);
