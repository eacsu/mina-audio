import { useState, useEffect } from "react";
import type { Interval } from "./scope.js";
export const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(n, max));
export const span = (v: Interval) => v.end - v.start;
export function fit(bounds: Interval, start: number, width: number) {
  width = clamp(width, Math.min(0.01, span(bounds)), span(bounds));
  start = clamp(start, bounds.start, bounds.end - width);
  return { start, end: start + width };
}
export function zoomTime(bounds: Interval, view: Interval, x: number, factor: number, shift = 0) {
  const width = clamp(span(view) * factor, Math.min(0.01, span(bounds)), span(bounds));
  return fit(bounds, view.start + x * (span(view) - width) + shift * span(view), width);
}
export type FollowMode = "continuous" | "page" | "off";
export interface FollowOptions {
  followMode?: FollowMode;
  followAnchor?: number;
}

export function trackingWindow(bounds: Interval, time: number, width: number, anchor = 1) {
  return fit(bounds, time - clamp(anchor) * width, width);
}

/** Browsing keeps its own viewport. Resuming restores tracking at the browsed zoom. */
export function useTimeWindow(
  bounds: Interval,
  time: number | undefined,
  seconds = 10,
  key: unknown = bounds.start,
  { followMode = "continuous", followAnchor = 1 }: FollowOptions = {},
  playing = false,
) {
  const [manual, setManual] = useState<Interval>();
  const [placed, setPlaced] = useState<Interval>();
  const [width, setWidth] = useState(seconds);
  const [start, setStart] = useState(bounds.start);
  useEffect(() => {
    setPlaced(undefined);
    setStart(bounds.start);
    setWidth(seconds);
    setManual(undefined);
  }, [key, seconds]);
  // Start playback inside the chosen window before letting it scroll.
  const tracked =
    followMode === "continuous" && time !== undefined
      ? trackingWindow(bounds, time, width, followAnchor)
      : fit(bounds, start, width);
  const inside = placed && (time === undefined || (time >= placed.start && time <= placed.end));
  const scrolling = playing && placed && tracked.start > placed.start;
  const view = manual ?? (inside && !scrolling ? placed : tracked);
  useEffect(() => {
    if (scrolling) setPlaced(undefined);
  }, [scrolling]);
  function place(next: Interval) {
    setWidth(span(next));
    setStart(next.start);
    setManual(undefined);
    setPlaced(next);
  }
  useEffect(() => {
    if (manual || followMode !== "page" || time === undefined || !span(view)) return;
    if (time < view.start || (time >= view.end && view.end < bounds.end))
      setStart(fit(bounds, time - span(view) * 0.2, span(view)).start);
  }, [time, manual, view.start, view.end, bounds.start, bounds.end, followMode]);
  function resume() {
    setPlaced(undefined);
    if (followMode !== "off") setManual(undefined);
  }
  useEffect(() => {
    if (playing && followMode !== "off") setManual(undefined);
  }, [playing, followMode]);
  function change(next?: Interval) {
    setPlaced(undefined);
    if (next) setWidth(span(next));
    // A wheel zoom during playback keeps following. A pan detaches for inspection.
    if (next && playing && followMode === "continuous" && !manual && Math.abs(span(next) - span(view)) > 1e-7)
      return;
    setManual(next);
  }
  function follow(t = bounds.start) {
    setPlaced(undefined);
    setManual(undefined);
    setWidth(seconds);
    setStart(followMode === "off" ? bounds.start : fit(bounds, t - seconds * 0.2, seconds).start);
  }
  return { view, manual, place, change, follow, resume };
}
