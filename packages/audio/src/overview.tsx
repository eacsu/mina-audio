import type { PeakIndex } from "./peak-index.js";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Source } from "./renderer.js";
import type { Interval } from "./scope.js";
import { clamp, fit, span, zoomTime } from "./viewport.js";

export interface OverviewProps {
  source: Source | PeakIndex;
  sourceOffset?: number;
  viewport: Interval;
  extent?: Interval;
  playhead?: number;
  onViewportChange: (view: Interval, action?: "commit") => void;
  onPreview?: (view: Interval | undefined) => void;
  onSeek?: (time: number, view: Interval) => void;
  onResetView?: () => void;
}

export function AudioOverview({
  source,
  sourceOffset = 0,
  viewport,
  extent: supplied,
  playhead,
  onViewportChange,
  onPreview,
  onSeek,
  onResetView,
}: OverviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; range: Interval; edge: string } | null>(null);
  const [draft, setDraft] = useState<Interval>();
  function preview(view?: Interval) {
    setDraft(view);
    onPreview?.(view);
  }
  const extent = supplied ?? ("start" in source ? source : viewport);
  const { start, end } = extent;
  const length = end - start;
  const visible = draft ?? viewport;
  const pct = (t: number) => 100 * clamp((t - start) / length) + "%";
  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    function draw() {
      const width = (el.width = Math.round(el.clientWidth * Math.min(2, devicePixelRatio)));
      const height = (el.height = Math.round(el.clientHeight * Math.min(2, devicePixelRatio)));
      if (!width || !height || !length) return;
      const step = length / width;
      const peaks =
        "range" in source
          ? source.range(start - sourceOffset, end - sourceOffset, step, "wave").peaks
          : source.peaks;
      ctx.fillStyle = getComputedStyle(el).color;
      for (const p of peaks) {
        const x = Math.floor((p.time + sourceOffset - p.duration / 2 - start) / step);
        ctx.fillRect(
          x,
          ((1 - p.high) * height) / 2,
          Math.max(1, Math.ceil(p.duration / step)),
          Math.max(1, ((p.high - p.low) * height) / 2),
        );
      }
    }
    let timer: number | undefined;
    const schedule = () => {
      timer ??= window.setTimeout(() => {
        timer = undefined;
        draw();
      }, 100);
    };
    const stop = "subscribe" in source ? source.subscribe(schedule) : undefined;
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    const theme = new MutationObserver(draw);
    for (let node = el.parentElement; node; node = node.parentElement)
      theme.observe(node, { attributes: true, attributeFilter: ["data-theme"] });
    draw();
    return () => {
      clearTimeout(timer);
      stop?.();
      observer.disconnect();
      theme.disconnect();
    };
  }, [source, sourceOffset, start, end]);
  const latest = useRef({ extent, viewport, onViewportChange });
  latest.current = { extent, viewport, onViewportChange };
  useEffect(() => {
    const node = root.current!;
    let delta = 0,
      shift = 0,
      x = 0,
      frame = 0;
    function wheel(e: WheelEvent) {
      if (e.ctrlKey) return;
      const { extent, viewport } = latest.current;
      const pan = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (span(viewport) >= span(extent) && (pan || e.deltaY >= 0)) return;
      e.preventDefault();
      const rect = node.getBoundingClientRect();
      x = clamp(
        (extent.start + ((e.clientX - rect.left) / rect.width) * span(extent) - viewport.start) /
          span(viewport),
      );
      if (pan) shift += (e.deltaX || e.deltaY) / rect.width;
      else delta += e.deltaY * (e.deltaMode ? 16 : 1);
      frame ||= requestAnimationFrame(() => {
        const { extent, viewport, onViewportChange } = latest.current;
        onViewportChange(zoomTime(extent, viewport, x, Math.exp(clamp(delta * 0.002, -3, 3)), shift));
        shift = delta = frame = 0;
      });
    }
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      node.removeEventListener("wheel", wheel);
      cancelAnimationFrame(frame);
    };
  }, []);
  function time(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return start + length * clamp((e.clientX - rect.left) / rect.width);
  }
  function next(e: PointerEvent<HTMLDivElement>) {
    const { range, x, edge } = drag.current!;
    const t = time(e);
    const min = Math.min(0.01, length);
    if (edge === "left") return { start: clamp(t, start, range.end - min), end: range.end };
    if (edge === "right") return { start: range.start, end: clamp(t, range.start + min, end) };
    return fit(extent, range.start + t - x, span(range));
  }
  return (
    <div
      ref={root}
      className="ma-overview"
      role="group"
      aria-label="全局波形"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Home") onResetView?.();
        else if (["ArrowLeft", "ArrowRight", "+", "=", "-"].includes(e.key))
          onViewportChange(
            zoomTime(
              extent,
              viewport,
              0.5,
              e.key === "-" ? 2 : e.key.startsWith("Arrow") ? 1 : 0.5,
              e.key === "ArrowLeft" ? -0.2 : e.key === "ArrowRight" ? 0.2 : 0,
            ),
          );
        else return;
        e.preventDefault();
      }}
      onDoubleClick={onResetView}
      onPointerDown={(e) => {
        if (e.button !== 0 || !length || drag.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const x = time(e);
        const edge = (e.target as HTMLElement).dataset.edge ?? "";
        const range =
          !edge && (x < viewport.start || x > viewport.end)
            ? fit(extent, x - span(viewport) / 2, span(viewport))
            : viewport;
        drag.current = { range, x, edge };
        preview(range);
      }}
      onPointerMove={(e) => {
        if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) preview(next(e));
      }}
      onPointerCancel={() => {
        drag.current = null;
        preview(undefined);
      }}
      onPointerUp={(e) => {
        if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const { edge, x, range } = drag.current;
        const moved = Math.abs(time(e) - x) * e.currentTarget.clientWidth > 3 * length;
        const view = moved ? next(e) : range;
        if (!onSeek) onViewportChange(view);
        else if (!edge || moved) {
          onViewportChange(view, "commit");
          if (!moved) onSeek(time(e), view);
          else if (playhead === undefined || playhead < view.start || playhead > view.end)
            onSeek(view.start, view);
        }
        drag.current = null;
        preview(undefined);
      }}
    >
      <canvas ref={canvas} aria-label="全局波形缩略图" role="img" />
      {length > 0 && (
        <>
          <div
            className="ma-mask"
            style={{ left: pct(visible.start), right: 100 * clamp((end - visible.end) / length) + "%" }}
          >
            <b data-edge="left" />
            <b data-edge="right" />
          </div>
          {playhead !== undefined && playhead >= start && playhead <= end && (
            <i className="ma-head" style={{ left: `clamp(1px, ${pct(playhead)}, 100% - 1px)` }} />
          )}
        </>
      )}
    </div>
  );
}
