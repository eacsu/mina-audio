import type { AudioSession } from "./session.js";
import type { Interval } from "./scope.js";

export type Voice = { session: AudioSession; offset: number };

export function missing({ session, offset }: Voice, start: number, end: number) {
  const gaps: Interval[] = [];
  for (const part of session.available) {
    if (part.start + offset > start) gaps.push({ start, end: Math.min(end, part.start + offset) });
    start = Math.max(start, part.end + offset);
    if (start >= end) break;
  }
  if (start < end) gaps.push({ start, end });
  return gaps;
}

// AudioContext time is the only scheduling clock. Quantize both endpoints against
// the same absolute grid so fractional chunk boundaries never accumulate drift.
export class MultiClock {
  private context?: AudioContext;
  private master?: GainNode;
  private outputs: GainNode[] = [];
  private nodes = new Set<AudioBufferSourceNode>();
  private origin = 0;
  private scheduledUntil: number[] = [];
  private volume = 1;
  constructor(
    private count: number,
    private active: number,
  ) {}
  async unlock() {
    if (!this.context) {
      const ctx = (this.context = new AudioContext({ latencyHint: "interactive" }));
      const master = (this.master = ctx.createGain());
      master.gain.value = this.volume;
      master.connect(ctx.destination);
      this.outputs = Array.from({ length: this.count }, (_, i) => {
        const gain = ctx.createGain();
        gain.gain.value = +(i === this.active);
        gain.connect(master);
        return gain;
      });
    }
    await this.context.resume();
  }
  select(index: number) {
    if (index === this.active) return;
    this.active = index;
    const now = this.context?.currentTime ?? 0;
    this.outputs.forEach(({ gain }, i) => {
      if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(now);
      else {
        const v = gain.value;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(v, now);
      }
      gain.linearRampToValueAtTime(+(index === i), now + 0.008);
    });
  }
  setVolume = (v: number) => {
    this.volume = Math.max(0, Math.min(v, 1));
    if (this.master) this.master.gain.value = this.volume;
  };
  get time() {
    return (this.context?.currentTime ?? 0) - this.origin;
  }
  anchor(t: number) {
    this.scheduledUntil = [];
    this.origin = this.context!.currentTime + 0.012 - t;
  }
  schedule(voices: Voice[], start: number, end: number) {
    const ctx = this.context!;
    voices.forEach(({ session, offset }, i) => {
      const rate = session.history.format.sampleRate;
      // A lagging track can still fill the unscheduled part of the lookahead.
      const first = Math.max(
        Math.round(session.pcmStart * rate),
        this.scheduledUntil[i] ?? Math.round((start - offset) * rate),
        Math.floor((this.time - offset) * rate),
      );
      const last = Math.min(Math.round(session.pcmEnd * rate), Math.round((end - offset) * rate));
      this.scheduledUntil[i] = Math.max(first, last);
      if (first >= last) return;
      const when = this.origin + offset + first / rate;
      const late = Math.max(0, ctx.currentTime - when);
      if (late >= (last - first) / rate) return;
      const pcm = session.replay(first / rate, last / rate);
      const node = ctx.createBufferSource();
      node.buffer = ctx.createBuffer(1, pcm.length, rate);
      node.buffer.getChannelData(0).set(pcm);
      node.connect(this.outputs[i]);
      node.onended = () => {
        node.disconnect();
        this.nodes.delete(node);
      };
      node.start(when + late, late);
      this.nodes.add(node);
    });
  }
  stop() {
    for (const node of this.nodes) {
      node.stop();
      node.disconnect();
    }
    this.nodes.clear();
  }
  dispose() {
    this.stop();
    void this.context?.close();
    this.outputs = [];
    this.context = this.master = undefined;
  }
}
