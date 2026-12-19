import type { FileStream } from "./file-stream.js";
import { FileGroup } from "./file-group.js";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { AudioSession } from "./session.js";
import type { Interval } from "./scope.js";
import { MultiClock, missing } from "./multi-clock.js";

export type ComparisonTrack<T = AudioSession> = { id: string; source: T; offsetSamples?: number };
export type ComparisonOptions =
  | {
      mode: "file";
      tracks: readonly ComparisonTrack<FileStream>[];
      preloadSeconds?: number;
      activeTrack?: string;
      delaySeconds?: never;
      ended?: never;
      paused?: never;
    }
  | {
      mode: "live";
      tracks: readonly ComparisonTrack[];
      delaySeconds?: number;
      activeTrack?: string;
      /** Signal the end of capture so the delayed tail can play to completion. */
      ended?: boolean;
      paused?: boolean;
    };
type Snapshot = {
  state: "idle" | "paused" | "loading" | "playing" | "error";
  time: number;
  activeTrack: string;
  isLive: boolean;
  error?: string;
  revision: number;
  expired?: boolean;
  selection?: Interval;
};

class Scheduler {
  group?: FileGroup;
  private clock: MultiClock;
  private snapshot: Snapshot;
  private listeners = new Set<() => void>();
  private running = false;
  private ready = false;
  private token = 0;
  private limit = Infinity;
  private next = 0;
  private lastEnd = -1;
  private revision = "";
  private waiting = false;
  constructor(public options: ComparisonOptions) {
    if (options.mode === "file") this.group = new FileGroup(options.tracks);
    const tracks = options.tracks;
    const id = options.activeTrack ?? tracks[0]?.id;
    const active = tracks.findIndex((t) => t.id === id);
    if (
      active < 0 ||
      new Set(tracks.map((t) => t.id)).size !== tracks.length ||
      tracks.some((t) => !Number.isSafeInteger(t.offsetSamples ?? 0))
    )
      throw new Error("请提供有效的音轨及唯一 ID");
    this.clock = new MultiClock(tracks.length, active);
    this.snapshot = { state: "idle", activeTrack: id, time: 0, isLive: !this.group, revision: 0 };
  }
  get voices() {
    return this.options.tracks.map(({ source, offsetSamples = 0 }, i) => {
      const session = "session" in source ? this.group!.files[i].session : source;
      return {
        session,
        offset: offsetSamples / session.history.format.sampleRate,
      };
    });
  }
  get extent() {
    if (this.group) return { start: 0, end: this.group.duration, liveEdge: this.group.duration };
    const [primary] = this.voices;
    const start = Math.max(0, primary.session.pcmStart + primary.offset);
    const end = Math.max(start, primary.session.pcmEnd + primary.offset);
    const delay = this.options.delaySeconds ?? 2;
    return { start, end, liveEdge: Math.max(start, end - delay) };
  }
  get = () => this.snapshot;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private publish(patch: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...patch, revision: this.snapshot.revision + 1 };
    this.listeners.forEach((fn) => fn());
  }
  mount = () => {
    if (this.group) this.group.preload(0, 10, this.fail);
    const timer = setInterval(this.tick, 25);
    this.tick();
    return () => {
      clearInterval(timer);
      this.cancel();
      this.group?.dispose();
      this.clock.dispose();
    };
  };
  private cancel() {
    this.waiting = false;
    this.group?.cancel();
    this.token++;
    this.running = this.ready = false;
    this.clock.stop();
  }
  private fail = (error: unknown) => {
    this.cancel();
    this.publish({ state: "error", error: String(error) });
  };
  private tick = () => {
    try {
      this.advance();
    } catch (e) {
      this.fail(e);
    }
  };
  private advance() {
    const { start, end, liveEdge } = this.extent;
    const { isLive, state, selection } = this.snapshot;
    if (selection && selection.start < start)
      this.setSelection(selection.end > start ? { start, end: selection.end } : undefined);
    const revision = this.voices.map((v) => v.session.history.version).join("/");
    const changed = this.lastEnd !== end || this.revision !== revision;
    this.revision = revision;
    this.lastEnd = end;
    let t = this.snapshot.time;
    if (!this.ready) {
      if (changed)
        this.publish({
          time: isLive ? liveEdge : Math.max(start, t),
          expired: (!isLive && t < start) || this.snapshot.expired,
        });
      return;
    }
    const tail = this.group || this.options.ended || this.options.paused;
    if (this.group && this.options.mode === "file") {
      this.group.preload(t, this.options.preloadSeconds ?? 10, this.fail);
      const loaded = this.group.buffered(t, true).end;
      if (t < end && loaded <= t + 1e-7) {
        this.running = false;
        if (changed || state !== "loading") this.publish({ state: "loading" });
        return;
      }
    }
    if (t < start) {
      this.publish({ expired: true });
      t = start;
      this.clock.stop();
      this.running = false;
    }
    if (!this.running) {
      if (isLive && !tail && end - start < (this.options.delaySeconds ?? 2)) {
        if (changed) this.publish({});
        return;
      }
      if (isLive && !tail && !this.waiting) t = liveEdge;
      if (t >= end && !tail) {
        this.waiting = true;
        if (changed) this.publish({ time: t });
        return;
      }
      this.waiting = false;
      this.clock.anchor(t);
      this.next = t;
      this.running = true;
    }
    t = Math.max(t, this.clock.time);
    const loaded = this.group?.buffered(this.snapshot.time, true).end ?? Infinity;
    if (
      this.group &&
      t >= this.next &&
      this.next >= loaded - 1e-7 &&
      loaded < Math.min(end, this.limit) - 1e-7
    ) {
      this.running = false;
      this.publish({ state: "loading", time: loaded });
      return;
    }
    if (this.group && t > this.next + 0.01) {
      t = this.next;
      this.clock.anchor(t);
    }
    const stop = Math.min(end, this.limit);
    if (t >= stop) {
      if (t >= this.limit || tail) {
        this.pause();
        this.publish({ time: stop, isLive: false });
      } else {
        this.running = false;
        this.waiting = true;
        this.publish({ state: "loading", time: stop });
      }
      return;
    }
    const horizon = Math.min(stop, loaded, t + (this.group ? 0.35 : 0.08));
    this.next = Math.max(t, this.next);
    if (horizon > this.next || (!this.group && horizon > t)) {
      this.clock.schedule(this.voices, Math.min(this.next, horizon), horizon);
      this.next = horizon;
    }
    if (t !== this.snapshot.time || state !== "playing") this.publish({ time: t, state: "playing" });
  }
  private begin(t: number, isLive: boolean, limit = Infinity, view?: Interval) {
    this.cancel();
    const token = this.token;
    this.limit = limit;
    this.publish({ time: t, isLive, state: "loading", expired: false, error: undefined });
    void Promise.all([this.clock.unlock(), this.group?.position(t, view)])
      .then(() => {
        if (token !== this.token) return;
        this.ready = true;
        this.tick();
      })
      .catch((error) => {
        if (token === this.token) this.fail(error);
      });
  }
  play = () => {
    const { time, isLive, selection, state } = this.snapshot;
    if (selection) {
      const resume =
        state === "paused" && time >= selection.start && time < selection.end && this.limit === selection.end;
      return this.playRange({ start: resume ? time : selection.start, end: selection.end });
    }
    const { start, end } = this.extent;
    this.begin(time >= end ? start : time, isLive);
  };
  pause = () => {
    this.cancel();
    this.publish({ state: "paused", isLive: false });
  };
  toggle = () => {
    if (this.playing) this.pause();
    else this.play();
  };
  private get playing() {
    return this.snapshot.state === "playing" || this.snapshot.state === "loading";
  }
  setSelection = (selection?: Interval) => {
    if (
      selection &&
      !(Number.isFinite(selection.start) && Number.isFinite(selection.end) && selection.end > selection.start)
    )
      throw new RangeError("选区无效");
    this.publish({ selection });
  };
  playRange = ({ start, end }: Interval) => {
    const extent = this.extent;
    const from = Math.max(extent.start, start);
    if (end > from && from < extent.end) this.begin(from, false, end);
  };
  seek = (time: number, _view?: Interval) => {
    if (!Number.isFinite(time)) throw new RangeError("播放位置无效");
    const t = Math.max(this.extent.start, Math.min(this.extent.end, time));
    if (this.playing) this.begin(t, false, Infinity, _view);
    else {
      this.cancel();
      this.publish({ time: t, isLive: false, state: "paused", expired: false, error: undefined });
      if (this.group) {
        const token = this.token;
        void this.group
          .position(t, _view)
          .then(() => {
            if (this.token !== token) return;
            this.group!.preload(t, 10, this.fail);
            this.publish({});
          })
          .catch((error) => {
            if (this.token === token) this.fail(error);
          });
      }
    }
  };
  returnToLive = () => {
    if (!this.group) {
      this.setSelection();
      this.begin(this.extent.liveEdge, true);
    }
  };
  setVolume = (v: number) => this.clock.setVolume(v);
  setActiveTrack = (activeTrack: string) => {
    const i = this.options.tracks.findIndex((t) => t.id === activeTrack);
    if (i < 0) throw new RangeError("未知音轨");
    this.clock.select(i);
    this.publish({ activeTrack });
  };
}
export function useComparisonPlayer(options: ComparisonOptions) {
  const ref = useRef<Scheduler | null>(null);
  const old = ref.current?.options;
  if (
    !old ||
    old.mode !== options.mode ||
    old.tracks.length !== options.tracks.length ||
    old.tracks.some(
      (t, i) =>
        t.source !== options.tracks[i].source ||
        t.id !== options.tracks[i].id ||
        t.offsetSamples !== options.tracks[i].offsetSamples,
    )
  )
    ref.current = new Scheduler(options);
  const player = ref.current!;
  const delay = options.delaySeconds ?? 2;
  if (options.mode === "file" && !((options.preloadSeconds ?? 10) >= 1))
    throw new RangeError("预加载时长至少为 1 秒");
  if (
    options.mode === "live" &&
    (!Number.isFinite(delay) || delay < 0 || delay >= player.voices[0].session.history.format.seconds)
  )
    throw new RangeError("现场延迟应小于缓存时长");
  useEffect(() => {
    const changed = player.options.delaySeconds !== options.delaySeconds;
    player.options = options;
    if (changed && player.get().isLive && player.get().state === "playing") player.returnToLive();
  }, [player, options]);
  useEffect(() => {
    if (options.activeTrack !== undefined) player.setActiveTrack(options.activeTrack);
  }, [player, options.activeTrack]);
  useEffect(player.mount, [player]);
  const state = useSyncExternalStore(player.subscribe, player.get, player.get);
  const { start, end: duration, liveEdge } = player.extent;
  const voices = player.voices;
  return {
    ...state,
    start,
    duration,
    liveEdge,
    mode: options.mode,
    ended: options.ended,
    tracks: options.tracks,
    voices,
    files: player.group?.files,
    gaps: voices.map((v) =>
      player.group
        ? []
        : missing(
            v,
            start,
            options.ended
              ? duration
              : Math.min(duration, Math.max(v.session.pcmEnd + v.offset, liveEdge, state.time)),
          ),
    ),
    file: undefined,
    buffered: player.group?.buffered(state.time),
    play: player.play,
    toggle: player.toggle,
    pause: player.pause,
    seek: player.seek,
    playRange: player.playRange,
    setSelection: player.setSelection,
    setVolume: player.setVolume,
    setActiveTrack: player.setActiveTrack,
    returnToLive: player.returnToLive,
  };
}
export type ComparisonPlayer = ReturnType<typeof useComparisonPlayer>;
