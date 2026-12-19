import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { AudioSession } from "./session.js";
import type { Interval } from "./scope.js";
import type { FileStream } from "./file-stream.js";

type State = {
  time: number;
  state: "paused" | "playing" | "loading" | "idle" | "error";
  error?: string;
};
type Source = AudioSession | FileStream;

// Schedule at most half a second. The playhead stops on underrun, independently of the decoder.
class Scheduler {
  private context?: AudioContext;
  private gain?: GainNode;
  private volume = 1;
  private scheduled = new Set<AudioBufferSourceNode>();
  private timer?: ReturnType<typeof setInterval>;
  private frame = 0;
  private fetching = false;
  private ahead = 10;
  setPreload(seconds: number) {
    if (this.ahead === seconds) return;
    this.ahead = seconds;
    this.file?.pause();
  }
  private ticket = 0;
  private until = 0;
  private next = 0;
  private limit = Infinity;
  private subscribers = new Set<() => void>();
  private snapshot: State;
  private readonly original?: FileStream;
  private pending?: { ctrl: AbortController; resume: boolean };
  session: AudioSession;
  file?: FileStream;
  constructor(source: Source) {
    if ("session" in source) this.original = this.file = source;
    this.session = "session" in source ? source.session : source;
    this.snapshot = { time: this.session.history.start, state: "idle" };
  }
  get = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  };
  private publish(value: State) {
    this.snapshot = value;
    for (const listener of this.subscribers) listener();
  }
  private stop() {
    this.pending?.ctrl.abort();
    this.pending = undefined;
    this.ticket++;
    cancelAnimationFrame(this.frame);
    clearInterval(this.timer);
    this.timer = undefined;
    this.file?.pause();
    for (const node of this.scheduled) {
      node.stop();
      node.disconnect();
    }
    this.scheduled.clear();
  }
  private fail = (error: unknown) => {
    this.stop();
    this.publish({
      state: "error",
      time: this.snapshot.time,
      error: error instanceof Error ? error.message : String(error),
    });
  };
  // Keep scheduling on the background-safe timer, but paint from the actual audio clock.
  private progress = () => {
    if (this.timer === undefined) return;
    if (this.snapshot.state === "playing") {
      const time = this.until - Math.max(0, this.next - this.context!.currentTime);
      if (time !== this.snapshot.time) this.publish({ time, state: "playing" });
    }
    this.frame = requestAnimationFrame(this.progress);
  };
  private tick = () => {
    try {
      const ctx = this.context!;
      const now = ctx.currentTime;
      const history = this.session.history;
      const rate = history.format.sampleRate;
      const time = this.until - Math.max(0, this.next - now);
      const tolerance = 0.51 / rate;
      if (
        this.file &&
        !this.fetching &&
        !this.file.done &&
        this.limit === Infinity &&
        ((!this.file.fullyBuffered &&
          this.file.bufferedEnd - time < this.ahead - Math.min(1, this.ahead / 4)) ||
          history.end - time < Math.min(this.ahead * 0.75, history.format.seconds / 3))
      ) {
        const ticket = this.ticket;
        // Yield between small batches to recheck the clock and playback policy.
        const ahead = Math.min(this.ahead, this.file.bufferedEnd - time + 4.8);
        const pending = this.file.preload(Math.min(history.end, time), ahead);
        this.fetching = true;
        void pending
          .catch((e) => {
            if (ticket === this.ticket) this.fail(e);
          })
          .finally(() => {
            this.fetching = false;
          });
      }
      const end = Math.min(history.end, this.limit);
      while (this.next < now + 0.5 && end - this.until > tolerance) {
        const stop = Math.min(this.until + 0.25, end);
        const samples = this.session.replay(this.until, stop);
        if (!samples.length) break;
        const buffer = ctx.createBuffer(1, samples.length, rate);
        buffer.getChannelData(0).set(samples);
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(this.gain!);
        this.scheduled.add(node);
        node.onended = () => {
          this.scheduled.delete(node);
          node.disconnect();
        };
        this.next = Math.max(now, this.next);
        node.start(this.next);
        this.next += buffer.duration;
        this.until = stop;
      }
      if (this.next <= now && time >= end - tolerance && (this.file?.done || Number.isFinite(this.limit))) {
        this.stop();
        this.publish({ time: end, state: "paused" });
      } else {
        const state = this.next > now ? "playing" : "loading";
        if (state !== this.snapshot.state || document.hidden) this.publish({ time, state });
      }
    } catch (error) {
      this.fail(error);
    }
  };
  private async play(start: number, limit = Infinity) {
    this.stop();
    const current = this.ticket;
    try {
      const h = this.session.history;
      if (
        !Number.isFinite(start) ||
        start < h.start - 1e-8 ||
        start > h.end ||
        !(limit > start) ||
        (Number.isFinite(limit) && limit > h.end + 1e-8)
      )
        throw new RangeError("选区已过期或尚未接收");
      this.limit = this.file ? limit : Math.min(h.end, limit);
      this.publish({ time: start, state: "loading" });
      if (!this.context) {
        this.context = new AudioContext();
        this.gain = this.context.createGain();
        this.gain.connect(this.context.destination);
        this.gain.gain.value = this.volume;
      }
      await this.context.resume();
      if (current !== this.ticket) return;
      this.until = start;
      this.next = this.context.currentTime;
      this.timer = setInterval(this.tick, 40);
      this.tick();
      if (this.timer !== undefined) this.frame = requestAnimationFrame(this.progress);
    } catch (error) {
      if (current === this.ticket) this.fail(error);
    }
  }
  // Switch playback windows only after the requested samples are ready. A newer seek wins.
  private async locate(time: number, resume: boolean, view?: Interval, limit = Infinity) {
    const file = this.file!;
    const h = this.session.history;
    this.stop();
    const ctrl = new AbortController();
    const request = (this.pending = { ctrl, resume });
    this.publish({ time, state: resume ? "loading" : "paused" });
    const visible =
      view &&
      view.start <= time &&
      view.end >= time &&
      view.end - view.start <= Math.min(12, h.format.seconds - 1)
        ? view
        : undefined;
    const start = visible?.start ?? time;
    const end = Number.isFinite(limit) ? limit : (visible?.end ?? time + 2);
    try {
      const next = await file.inspect(start, end, ctrl.signal, "playback");
      if (ctrl.signal.aborted) return;
      this.pending = undefined;
      if (file !== this.original) file.dispose();
      this.file = next;
      this.session = next.session;
      const at = Math.min(time, this.session.history.end);
      if (request.resume) void this.play(at, limit);
      else this.publish({ time: at, state: "paused" });
    } catch (error) {
      if (!ctrl.signal.aborted) this.fail(error);
    }
  }
  playRange = ({ start, end }: Interval) => {
    const h = this.session.history;
    if (this.file && (start < h.start || end > h.end)) void this.locate(start, true, undefined, end);
    else void this.play(start, end);
  };
  pause = () => {
    this.stop();
    this.publish({ time: this.snapshot.time, state: "paused" });
  };
  toggle = (): void => {
    const { state, time } = this.snapshot;
    if (this.pending) {
      this.pending.resume = !this.pending.resume;
      this.publish({ time, state: this.pending.resume ? "loading" : "paused" });
      return;
    }
    if (state === "playing" || state === "loading") return this.pause();
    const h = this.session.history;
    if (this.file && (time < h.start || time > h.end)) return void this.locate(time, true);
    if (this.file?.done && time >= h.end && h.start > 0) return void this.locate(0, true);
    void this.play(time < h.start || (time >= h.end && (!this.file || this.file.done)) ? h.start : time);
  };
  seek = (time: number, view?: Interval): void => {
    if (!Number.isFinite(time)) return;
    const h = this.session.history;
    const resume = this.snapshot.state === "playing" || this.snapshot.state === "loading";
    if (this.file) {
      time = Math.max(0, Math.min(time, this.file.timelineEnd));
      if (time < h.start || time > h.end) return void this.locate(time, resume, view);
    }
    time = Math.min(h.end, Math.max(h.start, time));
    if (resume) void this.play(time);
    else {
      this.stop();
      this.publish({ time, state: "paused" });
    }
  };
  setVolume = (value: number) => {
    this.volume = Math.max(0, Math.min(1, value));
    if (this.gain) this.gain.gain.value = this.volume;
  };
  dispose = () => {
    this.stop();
    if (this.file !== this.original) this.file?.dispose();
    void this.context?.close();
    this.context = this.gain = undefined;
  };
}

export function useWindowPlayer(source: Source, { preloadSeconds = 10 }: { preloadSeconds?: number } = {}) {
  if (!(preloadSeconds >= 1)) throw new RangeError("预加载时长至少为 1 秒");
  const player = useMemo(() => new Scheduler(source), [source]);
  useEffect(() => player.setPreload(preloadSeconds), [player, preloadSeconds]);
  const state = useSyncExternalStore(player.subscribe, player.get, player.get);
  useEffect(() => player.dispose, [player]);
  const { history } = player.session;
  return {
    ...state,
    file: player.file,
    buffered: player.file ? { start: history.start, end: player.file.bufferedEnd } : undefined,
    start: player.file ? 0 : history.start,
    duration: player.file?.timelineEnd ?? history.end,
    toggle: player.toggle,
    pause: player.pause,
    seek: player.seek,
    setVolume: player.setVolume,
    playRange: player.playRange,
  };
}
export type WindowPlayer = ReturnType<typeof useWindowPlayer>;
