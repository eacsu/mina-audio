import type { FileStream } from "./file-stream.js";
import type { Interval } from "./scope.js";
import type { ComparisonTrack } from "./comparison-player.js";

/** Only replacement windows belong to the player. Callers own the original files. */
export class FileGroup {
  files: FileStream[];
  private offsets: number[];
  private request?: AbortController;
  private generation = 0;
  private fetching = new Set<FileStream>();
  private failed = new Set<FileStream>();
  constructor(private tracks: readonly ComparisonTrack<FileStream>[]) {
    this.files = tracks.map((t) => t.source);
    this.offsets = tracks.map((t) => (t.offsetSamples ?? 0) / t.source.session.history.format.sampleRate);
  }
  get duration() {
    return Math.max(...this.files.map((f, i) => f.timelineEnd + this.offsets[i]));
  }
  private finished(f: FileStream, t: number) {
    return (f.done || (!f.estimated && f.duration !== undefined)) && t >= f.timelineEnd - 1e-7;
  }
  buffered(time: number, decoded = false) {
    let start = 0,
      end = this.duration;
    this.files.forEach((f, i) => {
      const offset = this.offsets[i];
      if (this.finished(f, time - offset)) return;
      start = Math.max(start, f.session.pcmStart + offset);
      end = Math.min(end, (decoded ? f.session.pcmEnd : f.bufferedEnd) + offset);
    });
    return { start, end };
  }
  cancel() {
    this.request?.abort();
    this.request = undefined;
    this.generation++;
    this.fetching.clear();
    this.files.forEach((f) => f.pause());
  }
  dispose() {
    this.cancel();
    this.files.forEach((f, i) => {
      if (f !== this.tracks[i].source) f.dispose();
    });
    this.files = this.tracks.map((t) => t.source);
  }
  async position(t: number, view?: Interval) {
    const ctrl = (this.request = new AbortController());
    const old = this.files;
    try {
      const next = await Promise.all(
        old.map(async (f, i) => {
          const at = Math.max(0, t - this.offsets[i]);
          if (this.finished(f, at)) return f;
          const h = f.session.history;
          if (
            !this.failed.has(f) &&
            at >= h.start - 1e-7 &&
            at < h.end - 1e-7 &&
            (!view || view.start - this.offsets[i] >= h.start - 1e-7)
          )
            return f;
          const capacity = h.format.seconds;
          const left = Math.max(
            0,
            Math.min(at, Math.max(at - capacity * 0.5, (view?.start ?? t - 10) - this.offsets[i])),
          );
          const right = Math.min(
            left + capacity * 0.9,
            Math.max(at + 0.2, (view?.end ?? t + 1) - this.offsets[i]),
          );
          try {
            return await f.inspect(left, right, ctrl.signal, "playback");
          } catch (e) {
            throw new Error(this.tracks[i].id + " 加载失败：" + String(e));
          }
        }),
      );
      ctrl.signal.throwIfAborted();
      this.files = next;
      old.forEach((f, i) => {
        if (f !== next[i] && f !== this.tracks[i].source) f.dispose();
      });
      this.failed.clear();
    } catch (e) {
      ctrl.abort();
      throw e;
    } finally {
      if (this.request === ctrl) this.request = undefined;
    }
  }
  preload(time: number, ahead: number, fail: (e: unknown) => void) {
    const generation = this.generation;
    this.files.forEach((f, i) => {
      const at = Math.max(0, time - this.offsets[i]);
      const h = f.session.history;
      if (this.fetching.has(f) || f.done || this.finished(f, at) || at < h.start - 1e-6) return;
      if (h.end - at >= Math.min(ahead, h.format.seconds / 2) * 0.8 && f.bufferedEnd - at >= ahead * 0.8)
        return;
      this.fetching.add(f);
      void f
        .preload(Math.min(h.end, at), ahead)
        .catch((e) => {
          if (this.generation !== generation) return;
          this.failed.add(f);
          fail(new Error(this.tracks[i].id + " 缓冲失败：" + String(e)));
        })
        .finally(() => {
          if (this.generation === generation) this.fetching.delete(f);
        });
    });
  }
}
