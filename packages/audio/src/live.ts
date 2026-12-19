import { StreamResampler } from "./resampler.js";
import type { PCMFrame } from "./history.js";
export interface PlaybackOptions {
  latency?: number;
  capacity?: number;
  workletURL?: string | URL;
}
export class LiveAudioPlayer {
  private context?: AudioContext;
  private gain?: GainNode;
  private processor?: AudioWorkletNode;
  private sources = new Set<AudioBufferSourceNode>();
  private next = 0;
  private expected?: number;
  private rate = 0;
  private volume = 0.8;
  private muted = false;
  private resampler = new StreamResampler();
  private latency: number;
  private capacity: number;
  private workletURL?: string | URL;
  constructor({ latency = 0.12, capacity = 0.6, workletURL }: PlaybackOptions = {}) {
    if (!(latency > 0 && capacity > latency && Number.isFinite(capacity)))
      throw new RangeError("播放缓冲无效");
    this.latency = latency;
    this.capacity = capacity;
    this.workletURL = workletURL;
  }
  get state() {
    return this.context?.state ?? "closed";
  }
  get engine() {
    return this.processor ? "worklet" : this.gain ? "buffer" : "idle";
  }
  async start() {
    if (this.context) return this.context.resume();
    const context = new AudioContext({ latencyHint: "interactive" });
    this.context = context;
    try {
      await context.resume();
      if (this.context !== context) return;
      if (context.state !== "running") throw new Error("请点击继续播放");
      const gain = context.createGain();
      gain.gain.value = this.muted ? 0 : this.volume;
      gain.connect(context.destination);
      if (this.workletURL && context.audioWorklet) {
        try {
          await context.audioWorklet.addModule(this.workletURL);
          if (this.context !== context) return;
          this.processor = new AudioWorkletNode(context, "mina-pcm-output", {
            numberOfInputs: 0,
            outputChannelCount: [1],
            processorOptions: { latency: this.latency, capacity: this.capacity },
          });
          this.processor.connect(gain);
        } catch {
          this.processor = undefined;
        }
      }
      if (this.context === context) this.gain = gain;
    } catch (error) {
      if (this.context === context) this.stop();
      throw error;
    }
  }
  setVolume(volume: number, muted = false) {
    this.volume = Math.min(1, Math.max(volume, 0));
    this.muted = muted;
    if (this.gain)
      this.gain.gain.setTargetAtTime(muted ? 0 : this.volume, this.gain.context.currentTime, 0.008);
  }
  push({ samples, start, sampleRate, reset }: PCMFrame) {
    const context = this.context;
    if (!context || !this.gain) return;
    if (context.state !== "running") {
      this.flush();
      return;
    }
    if (
      !Number.isFinite(start) ||
      !(sampleRate > 0 && Number.isSafeInteger(sampleRate)) ||
      !samples.length ||
      !samples.every(Number.isFinite)
    )
      throw new Error("无效的实时音频帧");
    if (
      reset ||
      samples.length > Math.floor((this.capacity - this.latency) * sampleRate) ||
      sampleRate !== this.rate ||
      (this.expected !== undefined && Math.abs(start - this.expected) * sampleRate > 0.5)
    )
      this.flush();
    this.rate = sampleRate;
    this.expected = start + samples.length / sampleRate;
    const input = samples.subarray(
      Math.max(0, samples.length - Math.floor((this.capacity - this.latency) * sampleRate)),
    );
    if (!input.length) return;
    if (this.processor) {
      const pcm = this.resampler.convert(input, sampleRate, context.sampleRate);
      if (!pcm.length) return;
      this.processor.port.postMessage({ pcm }, [pcm.buffer]);
      return;
    }
    const now = context.currentTime;
    if (this.next + input.length / sampleRate > now + this.capacity) this.flush();
    const buffer = context.createBuffer(1, input.length, sampleRate);
    buffer.getChannelData(0).set(input);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
    };
    this.sources.add(source);
    if (this.next <= now) this.next = now + this.latency;
    source.start(this.next);
    this.next += buffer.duration;
  }
  flush() {
    this.processor?.port.postMessage({ reset: true });
    this.expected = undefined;
    this.next = 0;
    this.resampler.reset();
    for (const node of this.sources) {
      node.stop();
      node.disconnect();
    }
    this.sources.clear();
  }
  stop() {
    this.flush();
    this.processor?.disconnect();
    this.processor = undefined;
    this.gain?.disconnect();
    this.gain = undefined;
    void this.context?.close();
    this.context = undefined;
  }
}
