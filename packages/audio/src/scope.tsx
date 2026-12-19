import { MeterMotion, type MeterSmoothing, type Levels } from "./meter-motion.js";
export type { MeterSmoothing } from "./meter-motion.js";
import { themePalette } from "./palettes.js";
import { useGestures } from "./gestures.js";
import { useMemo, useEffect, useRef, useState, type PointerEvent } from "react";
import {
  zoomFrequency,
  frequencyTicks,
  frequencyAxis,
  raster,
  type Source,
  type DisplayOptions,
} from "./renderer.js";
import { toDB, binCount } from "./fft.js";

export type Interval = { start: number; end: number };
export type Region = Interval & { label?: string; color?: string };
export interface ScopeProps extends DisplayOptions {
  source: Source;
  sourceOffset?: number;
  /** Omit for automatic live follow or a complete static recording. */
  viewport?: Interval;
  extent?: Interval;
  axisPosition?: "inside" | "outside" | "hidden";
  showLegend?: boolean;
  wheelZoom?: boolean;
  onFrequencyRangeChange?: (range: [number, number]) => void;
  onAmplitudeScaleChange?: (gain: number) => void;
  regions?: Region[];
  selection?: Interval;
  playhead?: number;
  onSelect?: (selection: Interval) => void;
  onSeek?: (time: number, viewport?: Interval) => void;
  onViewportChange?: (viewport: Interval) => void;
  onResetView?: () => void;
  seconds?: number;
  refreshHz?: number;
  wave?: boolean;
  spectrum?: boolean;
}
export function AudioRegion({ region, viewport }: { region: Region; viewport: Interval }) {
  const { start, end } = viewport;
  const from = Math.max(region.start, start),
    to = Math.min(region.end, end);
  if (to <= from) return null;
  return (
    <span
      className="ma-region"
      title={region.label}
      style={{
        background: region.color,
        left: percent(from, viewport),
        width: (100 * (to - from)) / (end - start) + "%",
      }}
    >
      {region.label}
    </span>
  );
}
function percent(time: number, window: Interval) {
  return (100 * (time - window.start)) / (window.end - window.start) + "%";
}
export function AudioTimeline({ viewport, relative = false }: { viewport: Interval; relative?: boolean }) {
  const duration = viewport.end - viewport.start;
  return (
    <div className="ma-axis">
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i}>
          {Number(
            ((relative ? -duration : viewport.start) + (duration * i) / 5).toFixed(duration < 2 ? 3 : 2),
          )}{" "}
          s
        </span>
      ))}
    </div>
  );
}
export function Waveform(props: ScopeProps) {
  return <AudioScope {...props} wave spectrum={false} />;
}
export function Spectrogram(props: ScopeProps) {
  return <AudioScope {...props} wave={false} spectrum />;
}
function initialWindow(source: Source, seconds?: number) {
  const end = source.end;
  return {
    start:
      seconds !== undefined ? end - seconds : "view" in source ? end - source.format.seconds : source.start,
    end,
  };
}
export function AudioScope(props: ScopeProps) {
  const {
    source,
    seconds,
    viewport: external,
    regions = [],
    selection,
    playhead,
    wave = true,
    spectrum = true,
    scale,
    minHz: baseMin,
    maxHz: baseMax,
    minDB,
    maxDB,
    palette,
    pixelRatio,
    refreshHz = 25,
    onSelect,
    onSeek,
    onViewportChange,
  } = props;
  const [band, setBand] = useState<[number, number]>();
  const minHz = band?.[0] ?? baseMin,
    maxHz = band?.[1] ?? baseMax;
  useEffect(() => setBand(undefined), [baseMin, baseMax, source.format.sampleRate]);
  const original = useRef<[number, number] | undefined>(undefined);
  function frequency(range?: [number, number]) {
    if (range && !original.current)
      original.current = [baseMin ?? 0, baseMax ?? source.format.sampleRate / 2];
    if (props.onFrequencyRangeChange) {
      const next = range ?? original.current;
      if (next) props.onFrequencyRangeChange(next);
    } else setBand(range);
    if (!range) original.current = undefined;
  }
  const [gain, setGain] = useState(1);
  const amplitudeScale = Math.max(1, Math.min(256, props.amplitudeScale ?? gain));
  function adjustAmplitude(value: number) {
    const next = Math.max(1, Math.min(256, value));
    setGain(next);
    props.onAmplitudeScaleChange?.(next);
  }
  const amplitude = Number((1 / amplitudeScale).toPrecision(3));
  const [local, setLocal] = useState<Interval>();
  const viewport = external ?? local;
  useEffect(() => setLocal(undefined), [source]);
  const auto = "view" in source && !viewport;
  const waveCanvas = useRef<HTMLCanvasElement>(null),
    spectrumCanvas = useRef<HTMLCanvasElement>(null);
  const clickTime = useRef<number | null>(null);
  const cursor = useRef<{ x: number; time: number } | null>(null);
  const current = useRef<Interval>(viewport ?? initialWindow(source, seconds));
  const [hover, setHover] = useState<{
    x: number;
    time: number;
    hz?: number;
    db?: number;
  }>();
  const [drag, setDrag] = useState<Interval>();
  const [drawn, setBounds] = useState(current.current);
  const bounds = viewport ?? drawn;
  const [empty, setEmpty] = useState(true);
  const [height, setHeight] = useState(250);
  const rate = source.format.sampleRate;
  const { axis, ticks } = useMemo(() => {
    const options = { minHz, maxHz, scale };
    return { axis: frequencyAxis(rate, options), ticks: frequencyTicks(rate, options, height) };
  }, [rate, minHz, maxHz, scale, height]);
  const showAbsolute = !auto || !!regions.length || !!selection || playhead !== undefined;
  const left = viewport?.start,
    right = viewport?.end;
  // A moving playback viewport reuses the raster, including its incremental pixel cache.
  const windowRef = useRef(viewport);
  const gainRef = useRef(amplitudeScale);
  gainRef.current = amplitudeScale;
  const redraw = useRef<() => void>(() => {});
  useEffect(() => {
    windowRef.current = left !== undefined && right !== undefined ? { start: left, end: right } : undefined;
    redraw.current();
  }, [left, right, amplitudeScale]);
  useEffect(() => {
    const options = {
      get amplitudeScale() {
        return gainRef.current;
      },
      scale,
      minHz,
      maxHz,
      minDB,
      maxDB,
      palette,
      pixelRatio,
    };
    const drawWave = waveCanvas.current && raster(waveCanvas.current, source, "wave", options);
    const canvas = spectrumCanvas.current;
    let colors = canvas && (palette ?? themePalette(canvas));
    const track = canvas?.parentElement;
    if (colors) track?.style.setProperty("--ma-spectrum-floor", colors[0]);
    let drawSpectrum = canvas && raster(canvas, source, "spectrum", options);
    let frame = 0;
    let last = -Infinity;
    let timer: number | undefined;
    function render() {
      frame = 0;
      last = performance.now();
      const range = windowRef.current ?? initialWindow(source, seconds);
      current.current = range;
      setEmpty(source.end <= source.start);
      if (!windowRef.current) {
        if (showAbsolute) setBounds(range);
        else setBounds((prev) => (prev.end - prev.start === range.end - range.start ? prev : range));
      }
      const offset = props.sourceOffset ?? 0;
      drawWave?.(range.start - offset, range.end - offset);
      drawSpectrum?.(range.start - offset, range.end - offset);
    }
    function schedule() {
      if (frame || timer !== undefined || document.hidden) return;
      const delay = 1000 / refreshHz - (performance.now() - last);
      if (refreshHz >= 60 || delay <= 0) frame = requestAnimationFrame(render);
      else
        timer = window.setTimeout(() => {
          timer = undefined;
          if (!document.hidden) frame = requestAnimationFrame(render);
        }, delay);
    }
    redraw.current = schedule;
    function refreshTheme() {
      if (canvas && !palette && colors !== themePalette(canvas)) {
        colors = themePalette(canvas);
        track?.style.setProperty("--ma-spectrum-floor", colors[0]);
        drawSpectrum = raster(canvas, source, "spectrum", options);
      }
      schedule();
    }
    const system = matchMedia("(prefers-color-scheme: dark)");
    system.addEventListener("change", refreshTheme);
    const theme = new MutationObserver(refreshTheme);
    for (let el: HTMLElement | null = waveCanvas.current ?? canvas; el; el = el.parentElement)
      theme.observe(el, {
        attributes: true,
        attributeFilter: ["data-theme", "style", "class"],
      });
    const observer = new ResizeObserver(() => {
      if (spectrumCanvas.current) setHeight(spectrumCanvas.current.clientHeight);
      schedule();
    });
    if (waveCanvas.current) observer.observe(waveCanvas.current);
    if (spectrumCanvas.current) observer.observe(spectrumCanvas.current);
    const unsubscribe = "view" in source ? source.subscribe(schedule) : undefined;
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      redraw.current = () => {};
      unsubscribe?.();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      theme.disconnect();
      track?.style.removeProperty("--ma-spectrum-floor");
      system.removeEventListener("change", refreshTheme);
      observer.disconnect();
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [
    source,
    props.sourceOffset,
    seconds,
    wave,
    spectrum,
    scale,
    minHz,
    maxHz,
    minDB,
    maxDB,
    palette,
    pixelRatio,
    refreshHz,
    showAbsolute,
  ]);
  function read(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const { start, end } = viewport ?? current.current;
    const time = start + x * (end - start);
    const spec = spectrumCanvas.current?.getBoundingClientRect();
    const hz =
      spec && event.clientY >= spec.top && event.clientY <= spec.bottom
        ? axis((event.clientY - spec.top) / spec.height)
        : undefined;
    let db: number | undefined;
    if (hz !== undefined) {
      const bin = Math.min(
        binCount(source.format) - 1,
        Math.round((hz * source.format.fftSize) / source.format.sampleRate),
      );
      if ("view" in source) db = source.read(time - (props.sourceOffset ?? 0), bin);
      else {
        const slice = source.spectra.find(
          (f) => Math.abs(f.time + (props.sourceOffset ?? 0) - time) <= f.duration / 2,
        );
        if (slice) db = toDB(slice.values[bin]);
      }
    }
    setHover({ x, time, hz, db });
    return time;
  }
  const interactive = props.wheelZoom ?? (!!onViewportChange || (!external && !auto));
  function reset() {
    frequency();
    adjustAmplitude(1);
    setLocal(undefined);
    props.onResetView?.();
  }
  const gesture = useGestures({
    enabled: interactive,
    bounds: props.extent ?? source,
    view: viewport ?? bounds,
    change: onViewportChange ?? setLocal,
    reset,
    vertical: (wave, y, factor) => {
      if (wave) adjustAmplitude(amplitudeScale / factor);
      else frequency(zoomFrequency(rate, source.format.fftSize, { scale, minHz, maxHz }, y, factor));
      setHover(undefined);
    },
  });
  const position = props.axisPosition ?? "inside";
  const overlay = drag ?? selection;
  return (
    <div
      className="ma-scope"
      data-axis={position}
      onPointerMove={(e) => {
        if (position !== "inside") return;
        for (const label of e.currentTarget.querySelectorAll<HTMLElement>(".ma-y span,.ma-axis span")) {
          const r = label.getBoundingClientRect();
          label.toggleAttribute(
            "data-near",
            e.clientX >= r.left - 12 &&
              e.clientX <= r.right + 12 &&
              e.clientY >= r.top - 12 &&
              e.clientY <= r.bottom + 12,
          );
        }
      }}
      onPointerLeave={(e) =>
        e.currentTarget.querySelectorAll("[data-near]").forEach((el) => el.removeAttribute("data-near"))
      }
    >
      <div className="ma-y">
        {wave && (
          <div>
            <span>+{amplitude}</span>
            <span>0</span>
            <span>−{amplitude}</span>
          </div>
        )}
        {spectrum && (
          <div className="ma-spec">
            {ticks.map(({ hz, y }, index) => (
              <span key={hz} style={{ top: y * 100 + "%" }}>
                {hz >= 1000 && hz % 1000 === 0 ? hz / 1000 + "k" : Math.round(hz).toLocaleString("en-US")}
                {index === 0 ? " Hz" : ""}
              </span>
            ))}
          </div>
        )}
      </div>
      <div
        className="ma-track"
        ref={gesture.ref}
        tabIndex={interactive ? 0 : undefined}
        onKeyDown={gesture.key}
        onClick={(e) => {
          // Native click counts distinguish the second click without delaying the first.
          const time = clickTime.current;
          clickTime.current = null;
          if (time !== null && (!interactive || e.detail !== 2)) onSeek?.(time);
        }}
        onDoubleClick={(e) => {
          if (!interactive) return;
          // Pointer capture retargets dblclick to the track, even over a canvas.
          const waveRect = waveCanvas.current?.getBoundingClientRect();
          const specRect = spectrumCanvas.current?.getBoundingClientRect();
          if (waveRect && e.clientY >= waveRect.top && e.clientY <= waveRect.bottom) adjustAmplitude(1);
          if (specRect && e.clientY >= specRect.top && e.clientY <= specRect.bottom) frequency();
        }}
        aria-label={
          interactive ? "滚轮缩放时间 · Shift + 滚轮平移 · Ctrl + 滚轮缩放纵轴 · Home 重置" : undefined
        }
        style={{ touchAction: onSelect || interactive ? "none" : "pan-y" }}
        onPointerDown={(e) => {
          clickTime.current = null;
          if (gesture.down(e)) {
            cursor.current = null;
            setDrag(undefined);
            return;
          }
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          cursor.current = { x: e.clientX, time: read(e) };
        }}
        onPointerMove={(e) => {
          if (gesture.move(e)) {
            setHover(undefined);
            return;
          }
          const time = read(e);
          const first = cursor.current;
          if (first && onSelect && Math.abs(e.clientX - first.x) > 3)
            setDrag({
              start: Math.min(time, first.time),
              end: Math.max(time, first.time),
            });
        }}
        onPointerLeave={() => setHover(undefined)}
        onPointerCancel={(e) => {
          gesture.up(e);
          cursor.current = null;
          setDrag(undefined);
        }}
        onPointerUp={(e) => {
          if (gesture.up(e)) return;
          const time = read(e),
            first = cursor.current;
          cursor.current = null;
          setDrag(undefined);
          if (first === null) return;
          if (onSelect && Math.abs(e.clientX - first.x) > 3)
            onSelect({
              start: Math.min(time, first.time),
              end: Math.max(time, first.time),
            });
          else clickTime.current = time;
        }}
      >
        {wave && <canvas ref={waveCanvas} role="img" aria-label="音频波形" />}
        {spectrum && (
          <canvas ref={spectrumCanvas} role="img" className="ma-spec" aria-label="语谱图，纵轴单位 Hz" />
        )}
        {props.showLegend && spectrum && (
          <div className="ma-legend">
            {minDB ?? -100}
            <SpectrumRamp palette={palette} />
            {maxDB ?? 0} dBFS
          </div>
        )}
        {empty && <span className="ma-empty">等待音频</span>}
        {regions.map((region, i) => (
          <AudioRegion key={i} region={region} viewport={bounds} />
        ))}
        {overlay && <AudioRegion region={overlay} viewport={bounds} />}
        {playhead !== undefined &&
          bounds.end > bounds.start &&
          playhead >= bounds.start &&
          playhead <= bounds.end + 1e-8 && (
            <i className="ma-head" style={{ left: `clamp(1px, ${percent(playhead, bounds)}, 100% - 1px)` }} />
          )}
        {hover && (
          <>
            <i style={{ left: hover.x * 100 + "%" }} />
            <output
              style={{
                [hover.x > 0.5 ? "right" : "left"]: (hover.x > 0.5 ? 1 - hover.x : hover.x) * 100 + "%",
              }}
            >
              {hover.time.toFixed(3)} s {hover.hz !== undefined && " · " + Math.round(hover.hz) + " Hz"}{" "}
              {hover.db !== undefined && " · " + hover.db.toFixed(1) + " dBFS"}
            </output>
          </>
        )}
      </div>
      <AudioTimeline viewport={bounds} relative={auto} />
    </div>
  );
}
interface LevelMeterProps extends Levels {
  smoothing?: false | MeterSmoothing;
  /** Change this when the source or playback position jumps. */
  resetKey?: unknown;
}

export function LevelMeter({ peakDB, rmsDB, smoothing, resetKey }: LevelMeterProps) {
  const [display, paint] = useState({ bars: { peakDB, rmsDB }, numbers: { peakDB, rmsDB } });
  const latest = useRef({ peakDB, rmsDB, smoothing });
  const wake = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    latest.current = { peakDB, rmsDB, smoothing };
    wake.current?.();
  }, [peakDB, rmsDB, smoothing]);
  const enabled = smoothing !== false;
  useEffect(() => {
    if (!enabled) return;
    let numbers: Levels = latest.current;
    let lastText = performance.now();
    let frame = 0;
    let motion = new MeterMotion(numbers, lastText);
    paint({ bars: numbers, numbers });
    function tick(now: number) {
      frame = 0;
      const raw = latest.current;
      if (raw.smoothing === false) return;
      const bars = motion.advance(raw, now, raw.smoothing);
      if (now - lastText >= 125) {
        numbers = raw;
        lastText = now;
      }
      paint({ bars, numbers });
      if (!bars.settled || numbers !== raw) frame = requestAnimationFrame(tick);
    }
    wake.current = () => {
      if (frame) return;
      motion = new MeterMotion(numbers, performance.now());
      frame = requestAnimationFrame(tick);
    };
    return () => {
      cancelAnimationFrame(frame);
      wake.current = undefined;
    };
  }, [enabled, resetKey]);
  const { bars, numbers } = enabled ? display : { bars: { peakDB, rmsDB }, numbers: { peakDB, rmsDB } };
  return (
    <div className="ma-levels">
      {(
        [
          ["峰值", bars.peakDB, numbers.peakDB],
          ["RMS", bars.rmsDB, numbers.rmsDB],
        ] as const
      ).map(([name, value, reading]) => {
        const text = Number.isFinite(reading) ? reading.toFixed(1) + " dBFS" : "不可用";
        return (
          <label key={name}>
            {name}
            <meter
              aria-label={name}
              min={-90}
              max={0}
              value={Number.isFinite(value) ? Math.max(-90, Math.min(0, value)) : -90}
              aria-valuetext={text}
            />
            <span>{Number.isFinite(reading) ? text : "—"}</span>
          </label>
        );
      })}
    </div>
  );
}
export function MiniWaveform({ levels }: { levels: readonly number[] }) {
  return (
    <div className="ma-mini" role="img" aria-label="音频电平历史">
      {levels.map((level, i) => (
        <span key={i} style={{ height: Math.min(100, Math.max(1, level * 100)) + "%" }} />
      ))}
    </div>
  );
}

export function SpectrumRamp({ palette }: { palette?: readonly string[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current!;
    function paint() {
      el.style.background = "linear-gradient(to right," + (palette ?? themePalette(el)).join(",") + ")";
    }
    paint();
    if (palette) return;
    const observer = new MutationObserver(paint);
    for (let parent = el.parentElement; parent; parent = parent.parentElement)
      observer.observe(parent, { attributes: true, attributeFilter: ["data-theme"] });
    const system = matchMedia("(prefers-color-scheme: dark)");
    system.addEventListener("change", paint);
    return () => {
      observer.disconnect();
      system.removeEventListener("change", paint);
    };
  }, [palette]);
  return <span ref={ref} className="ma-ramp" aria-hidden="true" />;
}
