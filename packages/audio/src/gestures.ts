import { useEffect, useRef, type PointerEvent, type KeyboardEvent } from "react";
import { clamp, span, zoomTime } from "./viewport.js";
import type { Interval } from "./scope.js";

interface Gestures {
  enabled: boolean;
  bounds: Interval;
  view: Interval;
  change: (view: Interval) => void;
  reset: () => void;
  vertical: (wave: boolean, y: number, factor: number) => void;
}
type Point = { x: number; y: number };
function pair(points: Map<number, Point>) {
  const [a, b] = Array.from(points.values());
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}
export function useGestures(config: Gestures) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(config);
  latest.current = config;
  const points = useRef(new Map<number, Point>()).current;
  const pan = useRef<{ x: number; view: Interval } | undefined>(undefined);
  const pinch = useRef<"horizontal" | "vertical" | undefined>(undefined);
  const factor = (delta: number) => Math.exp(clamp(delta * 0.002, -3, 3));
  function verticalAt(y: number, ratio: number) {
    const canvas = Array.from(ref.current!.querySelectorAll("canvas")).find((c) => {
      const r = c.getBoundingClientRect();
      return y >= r.top && y <= r.bottom;
    });
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    latest.current.vertical(
      !canvas.classList.contains("ma-spec"),
      clamp((y - rect.top) / rect.height),
      ratio,
    );
    return true;
  }
  useEffect(() => {
    const el = ref.current!;
    let frame = 0,
      delta = 0,
      dx = 0,
      x = 0,
      y = 0,
      ctrl = false;
    function flush() {
      const { view, bounds, change } = latest.current;
      if (ctrl) verticalAt(y, factor(delta));
      else change(zoomTime(bounds, view, x, factor(delta), dx));
      delta = dx = frame = 0;
    }
    function wheel(e: WheelEvent) {
      const { view, bounds, enabled } = latest.current;
      if (!enabled || !span(view) || span(bounds) <= 0) return;
      const rect = el.getBoundingClientRect();
      const horizontal = !e.ctrlKey && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY));
      if (!e.ctrlKey && span(view) >= span(bounds) && (horizontal || e.deltaY > 0)) return;
      if (e.ctrlKey && !(e.target instanceof HTMLCanvasElement)) return;
      e.preventDefault();
      if (frame && ctrl !== e.ctrlKey) {
        cancelAnimationFrame(frame);
        flush();
      }
      ctrl = e.ctrlKey;
      y = e.clientY;
      x = clamp((e.clientX - rect.left) / rect.width);
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
      if (horizontal) dx += ((e.deltaX || e.deltaY) * unit) / rect.width;
      else delta += e.deltaY * unit;
      frame ||= requestAnimationFrame(flush);
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("wheel", wheel);
    };
  }, []);
  function down(e: PointerEvent<HTMLDivElement>) {
    if (!config.enabled) return false;
    if (e.button === 1) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      pan.current = { x: e.clientX, view: config.view };
      return true;
    }
    if (e.pointerType === "touch") {
      e.currentTarget.setPointerCapture(e.pointerId);
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (points.size === 2) {
        const p = pair(points);
        pinch.current = p.width >= p.height ? "horizontal" : "vertical";
      }
    }
    return !!pinch.current;
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const { view, bounds, change } = config;
    const rect = e.currentTarget.getBoundingClientRect();
    if (pan.current) {
      change(zoomTime(bounds, pan.current.view, 0, 1, (pan.current.x - e.clientX) / rect.width));
      return true;
    }
    if (!pinch.current || points.size !== 2) return !!pinch.current;
    const a = pair(points);
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const b = pair(points);
    const ratio = pinch.current === "horizontal" ? Math.max(12, a.width) / Math.max(12, b.width) : 1;
    if (pinch.current === "vertical") verticalAt(b.y, Math.max(12, a.height) / Math.max(12, b.height));
    if (ratio !== 1 || a.x !== b.x)
      change(zoomTime(bounds, view, clamp((a.x - rect.left) / rect.width), ratio, (a.x - b.x) / rect.width));
    return true;
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const swallow = !!(pinch.current || pan.current);
    points.delete(e.pointerId);
    if (!points.size) pinch.current = undefined;
    pan.current = undefined;
    return swallow;
  }
  function key(e: KeyboardEvent) {
    if (!config.enabled) return;
    const { view, bounds, change, reset } = config;
    if (e.key === "Home") reset();
    else if (["ArrowRight", "ArrowLeft"].includes(e.key))
      change(zoomTime(bounds, view, 0, 1, e.key === "ArrowLeft" ? -0.2 : 0.2));
    else if (["+", "=", "-"].includes(e.key)) change(zoomTime(bounds, view, 0.5, e.key === "-" ? 2 : 0.5));
    else return;
    e.preventDefault();
  }
  return { ref, down, move, up, key };
}
