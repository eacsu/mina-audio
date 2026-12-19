import { useComparisonPlayer, type ComparisonPlayer } from "./comparison-player.js";
import type { AudioSession } from "./session.js";
import type { Region } from "./scope.js";
import { usePlaybackShortcut, type Shortcuts } from "./shortcuts.js";
import { playbackLevels, silence } from "./playback-levels.js";
import { useSessionAnalysis, type SessionAnalysis } from "./session-analysis.js";
export type { SessionAnalysis } from "./session-analysis.js";
import { AudioOverview } from "./overview.js";
import { useTimeWindow, fit, type FollowOptions } from "./viewport.js";
import { useFileDetail } from "./detail.js";
import type { FileStream } from "./file-stream.js";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AudioScope, LevelMeter, type ScopeProps, type Interval } from "./scope.js";
import { type AudioView } from "./history.js";

import type { Source } from "./renderer.js";
import { Gauge, CirclePlay, Radio, Snowflake, X } from "lucide-react";
import { IconButton, Select } from "@eacsu/mina-ui";
import { PlaybackControls, type Player, type WindowPlayer } from "./playback.js";

import { analyzeAsync, type OfflineOptions } from "./offline.js";
export { analyze, analyzeAsync } from "./offline.js";
export { AudioLoading } from "./loading.js";
export type FileProgress = { stage: "read" | "decode" | "analyze"; fraction?: number };

function readFile(file: Blob, signal: AbortSignal | undefined, report: (progress: FileProgress) => void) {
  report({ stage: "read", fraction: 0 });
  const reader = new FileReader();
  const cancel = () => reader.abort();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    reader.onprogress = ({ loaded }) => {
      if (!signal?.aborted && file.size) report({ stage: "read", fraction: loaded / file.size });
    };
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    reader.readAsArrayBuffer(file);
  }).finally(() => signal?.removeEventListener("abort", cancel));
}

export async function analyzeFile(
  file: Blob,
  options: Partial<OfflineOptions> = {},
  signal?: AbortSignal,
  report?: (progress: FileProgress) => void,
) {
  signal?.throwIfAborted();
  const bytes = await (report ? readFile(file, signal, report) : file.arrayBuffer());
  signal?.throwIfAborted();
  report?.({ stage: "decode" });
  const audio = new OfflineAudioContext(1, 1, options.sampleRate ?? 48000);
  const decoded = await audio.decodeAudioData(bytes);
  signal?.throwIfAborted();
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
  report?.({ stage: "analyze", fraction: 0 });
  return analyzeAsync(
    channels,
    { ...options, sampleRate: decoded.sampleRate },
    signal,
    report && ((fraction) => report({ stage: "analyze", fraction })),
  );
}
export interface WorkbenchProps extends ScopeProps, FollowOptions {
  controls?: ReactNode;
  transport?: boolean;
  defaultShowLevels?: boolean;
  analysis?: SessionAnalysis;
  realtime?: boolean;
  overview?: boolean;
  initialWindowSeconds?: number;
  file?: FileStream;
  player?: Player | WindowPlayer;
  shortcuts?: Shortcuts;
}
export function useAudioLevels(source: Source) {
  const [levels, set] = useState("view" in source ? source.levels : undefined);
  useEffect(() => {
    if (!("view" in source)) {
      set(undefined);
      return;
    }
    set(source.levels);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = source.subscribe(() => {
      if (timer === undefined)
        timer = setTimeout(() => {
          timer = undefined;
          set(source.levels);
        }, 100);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [source]);
  return levels;
}
export function SelectionControls({
  range,
  player,
  onClear,
}: {
  range: Interval;
  player?: Pick<Player, "playRange">;
  onClear: () => void;
}) {
  return (
    <div role="group" aria-label="选区" className="ma-actions">
      {player && (
        <IconButton label="试听选区" onClick={() => player.playRange(range)}>
          <CirclePlay aria-hidden="true" />
        </IconButton>
      )}
      <span>{(range.end - range.start).toFixed(3)} s</span>
      <IconButton label="清除选区" onClick={onClear}>
        <X aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function LiveLevels({ source }: { source: Source }) {
  const [levels, set] = useState(silence);
  useEffect(() => {
    if (!("view" in source)) return;
    let timer: ReturnType<typeof setTimeout>;
    const stop = source.subscribe(() => {
      set(source.levels);
      clearTimeout(timer);
      timer = setTimeout(() => set(silence), 150);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [source]);
  return <LevelMeter {...levels} resetKey={source} />;
}

function PlaybackLevels({ source, time }: { source: Source; time?: number }) {
  const last = useRef(time);
  const [generation, reset] = useState(0);
  useEffect(() => {
    if (time !== undefined && last.current !== undefined && Math.abs(last.current - time) > 0.15)
      reset((n) => n + 1);
    last.current = time;
  }, [time]);
  return (
    <LevelMeter
      key={generation}
      resetKey={source}
      {...(time === undefined ? silence : playbackLevels(source, time))}
    />
  );
}

export function AudioWorkbench({
  source: input,
  player,
  shortcuts,
  controls,
  transport = false,
  defaultShowLevels = false,
  analysis,
  realtime,
  overview,
  initialWindowSeconds = 10,
  followMode,
  followAnchor,
  file: initialFile,
  ...props
}: WorkbenchProps) {
  const activeFile = player && "file" in player ? player.file : undefined;
  const file = activeFile ?? initialFile;
  const source = activeFile?.session.history ?? input;
  realtime ??= !file;
  const [snapshot, setSnapshot] = useState<AudioView>();
  const [selection, setSelection] = useState<Interval>();
  const [showLevels, setShowLevels] = useState(defaultShowLevels);
  const range = props.selection ?? selection;
  const root = usePlaybackShortcut(player, shortcuts, range);
  useEffect(() => {
    setSnapshot(undefined);
    setSelection(undefined);
  }, [source]);
  const live = realtime && "view" in source;
  const computed = useSessionAnalysis(analysis, live);
  const plot = computed?.output?.history ?? source;
  const frozen = useMemo(() => {
    if (
      !snapshot ||
      !analysis ||
      !("view" in plot) ||
      snapshot.format === plot.format ||
      snapshot.start < plot.start ||
      snapshot.end > plot.end
    )
      return snapshot;
    return plot.view(snapshot.end - snapshot.start, snapshot.end);
  }, [snapshot, plot, analysis?.session]);
  const extent = props.extent ?? (file ? { start: 0, end: file.timelineEnd } : (snapshot ?? source));
  const time = props.playhead ?? player?.time;
  const playing = player?.state === "playing" || player?.state === "loading";
  const hasTransport = transport && !!player;
  const levelToggle = (live || player || props.playhead !== undefined) && (
    <IconButton
      label="电平表"
      variant="ghost"
      selected={showLevels}
      aria-pressed={showLevels}
      data-ma-playback-space=""
      onClick={() => setShowLevels((value) => !value)}
    >
      <Gauge aria-hidden="true" />
    </IconButton>
  );
  const [preview, setPreview] = useState<Interval>();
  const nav = useTimeWindow(
    extent,
    time,
    initialWindowSeconds,
    file?.peakIndex ?? source,
    { followMode, followAnchor },
    !live && playing,
  );
  const view = nav.manual ?? props.viewport ?? (live ? undefined : nav.view);
  const { detail, error } = useFileDetail(file, nav.manual);
  function navigate(next: Interval) {
    freeze();
    nav.change(next);
    props.onViewportChange?.(next);
  }
  function reset() {
    nav.follow(time);
    setSnapshot(undefined);
    props.onResetView?.();
  }
  const mask = view ?? fit(extent, extent.end - (props.seconds ?? 10), props.seconds ?? 10);
  function clearSelection() {
    setSelection(undefined);
    if (range) props.onSelect?.({ start: 0, end: 0 });
  }
  function freeze() {
    if (live && !snapshot && "view" in plot) setSnapshot(plot.view(Math.max(0.01, plot.end - plot.start)));
  }
  return (
    <div ref={root} className="ma-workbench">
      {(controls || live || (!hasTransport && levelToggle)) && (
        <div className="ma-controls">
          {controls}
          {!hasTransport && levelToggle}
          {live && (
            <IconButton
              label={snapshot ? "返回实时" : "冻结画面"}
              variant={snapshot ? "primary" : "ghost"}
              onClick={() => {
                if (snapshot) {
                  setSnapshot(undefined);
                  nav.change(undefined);
                  clearSelection();
                } else freeze();
              }}
            >
              {snapshot ? <Radio aria-hidden="true" /> : <Snowflake aria-hidden="true" />}
            </IconButton>
          )}
        </div>
      )}
      {error && <span role="alert">{error}</span>}
      {computed?.error && <span role="alert">参数未应用，已显示采集时的结果。{computed.error}</span>}
      <div className="ma-plots" aria-busy={computed?.busy}>
        {computed?.busy && (
          <span role="status" className="ma-reanalyzing">
            正在重算语谱图…
          </span>
        )}
        {(overview ?? !live) && (
          <AudioOverview
            source={file?.peakIndex ?? snapshot ?? source}
            extent={extent}
            viewport={mask}
            playhead={time}
            onPreview={setPreview}
            onViewportChange={(next, action) => {
              if (!action) return navigate(next);
              clearSelection();
              nav.place(next);
              props.onViewportChange?.(next);
            }}
            onSeek={props.onSeek ?? player?.seek}
            onResetView={reset}
          />
        )}
        <AudioScope
          {...props}
          source={detail?.session.history ?? frozen ?? plot}
          extent={extent}
          refreshHz={props.refreshHz ?? (live ? 25 : 60)}
          viewport={preview ?? view}
          seconds={props.seconds ?? initialWindowSeconds}
          onResetView={reset}
          selection={range}
          onViewportChange={navigate}
          onSelect={(range) => {
            freeze();
            setSelection(range);
            props.onSelect?.(range);
          }}
          playhead={props.playhead ?? player?.time}
          onSeek={(t) => {
            const seek = props.onSeek ?? player?.seek;
            if (!seek) return;
            if (!live && view && !props.viewport) nav.place(view);
            seek(t, view);
          }}
        />
      </div>
      {range && <SelectionControls range={range} player={player} onClear={clearSelection} />}
      {transport && player && (
        <PlaybackControls
          shortcuts={false}
          variant="embedded"
          actions={levelToggle}
          player={{
            ...player,
            seek(t: number) {
              clearSelection();
              if (activeFile) {
                const width = mask.end - mask.start;
                const next = t >= mask.start && t <= mask.end ? mask : fit(extent, t - width / 2, width);
                nav.place(next);
                player.seek(t, next);
              } else {
                nav.resume();
                player.seek(t);
              }
            },
          }}
        />
      )}
      {showLevels &&
        (live && !playing ? (
          <LiveLevels source={source} />
        ) : (
          <PlaybackLevels source={source} time={!player || player.state === "playing" ? time : undefined} />
        ))}
    </div>
  );
}

export interface AudioTrack {
  label: string;
  source: Source;
}
type Pair<T> = readonly [
  { label: string; source: T; regions?: Region[] },
  { label: string; source: T; regions?: Region[] },
];
export type AudioComparisonProps = FollowOptions &
  Pick<
    ScopeProps,
    | "regions"
    | "scale"
    | "minHz"
    | "maxHz"
    | "minDB"
    | "maxDB"
    | "palette"
    | "viewport"
    | "playhead"
    | "onSeek"
    | "onViewportChange"
    | "showLegend"
    | "onFrequencyRangeChange"
  > & {
    tracks: Pair<Source> | Pair<AudioSession> | Pair<FileStream>;
    player?: Player | WindowPlayer | ComparisonPlayer;
    shortcuts?: Shortcuts;
    selection?: Interval | null;
    onSelectionChange?: (value?: Interval) => void;
    analysisSettings?: SessionAnalysis["settings"];
    transport?: boolean;
    delaySeconds?: number;
    preloadSeconds?: number;
    ended?: boolean;
  };

export function AudioComparison(props: AudioComparisonProps) {
  const source = props.tracks[0].source;
  if (!props.player && ("session" in source || "history" in source))
    return <ConnectedComparison {...props} />;
  return <ComparisonView {...props} />;
}
function ConnectedComparison(props: AudioComparisonProps) {
  const [a, b] = props.tracks;
  const player = useComparisonPlayer(
    "session" in a.source && "session" in b.source
      ? {
          mode: "file",
          tracks: [
            { id: "A", source: a.source },
            { id: "B", source: b.source },
          ],
          preloadSeconds: props.preloadSeconds,
        }
      : {
          mode: "live",
          tracks: [
            { id: "A", source: a.source as AudioSession },
            { id: "B", source: b.source as AudioSession },
          ],
          ended: props.ended,
          delaySeconds: props.delaySeconds,
        },
  );
  return <ComparisonView {...props} player={player} />;
}
function ComparisonView(props: AudioComparisonProps) {
  const { tracks, player, shortcuts, followMode, followAnchor, selection, analysisSettings } = props;
  const multi = player && "voices" in player ? player : undefined;
  if (multi && multi.voices.length !== 2) throw new Error("对比视图需要两条音轨");
  const live = multi?.mode === "live" && !multi.ended;
  const [band, setBand] = useState<[number, number]>();
  const [gain, setGain] = useState(1);
  const [levels, showLevels] = useState(false);
  const [local, setLocal] = useState<Interval>();
  const [preview, setPreview] = useState<Interval>();
  const range = selection === undefined ? (multi ? multi.selection : local) : (selection ?? undefined);
  function select(next?: Interval) {
    if (multi && selection === undefined) multi.setSelection(next);
    else setLocal(next);
    props.onSelectionChange?.(next);
  }
  const root = usePlaybackShortcut(player, shortcuts, range);
  const a = multi?.tracks[0] ?? tracks[0],
    b = multi?.tracks[1] ?? tracks[1];
  useEffect(() => {
    setBand(undefined);
    setLocal(undefined);
    setGain(1);
  }, [a.source, b.source]);
  const plots = tracks.map(
    ({ source }, i) =>
      multi?.voices[i].session.history ??
      ("session" in source ? source.session.history : "history" in source ? source.history : source),
  );
  const all = multi
    ? { start: multi.start, end: Math.max(multi.start + 0.001, multi.duration) }
    : { start: Math.min(...plots.map((s) => s.start)), end: Math.max(...plots.map((s) => s.end)) };
  const time = props.playhead ?? player?.time;
  const playing = player?.state === "playing" || player?.state === "loading";
  const nav = useTimeWindow(all, time, 10, a.source, { followMode, followAnchor }, playing);
  const view = props.viewport ?? nav.view;
  const limit = Math.min(...plots.map((s) => s.format.sampleRate)) / 2;
  const seek = props.onSeek ?? player?.seek;
  function change(next: Interval, action?: "commit") {
    if (action) {
      select();
      nav.place(next);
    } else nav.change(next);
    props.onViewportChange?.(next);
  }
  function reset() {
    nav.follow(time);
    setBand(undefined);
    props.onViewportChange?.(fit(all, time ?? all.start, 10));
  }
  const active = multi?.tracks.findIndex((t) => t.id === multi.activeTrack) ?? 0;
  const transport = props.transport ?? !!multi;
  function toggle() {
    if (multi && selection === undefined) return multi.toggle();
    if (range && !playing && player) {
      const resume = player.state === "paused" && player.time >= range.start && player.time < range.end;
      player.playRange({ start: resume ? player.time : range.start, end: range.end });
    } else player?.toggle();
  }
  return (
    <div ref={root} className="ma-workbench ma-compare" data-sync={multi ? "" : undefined}>
      {!live &&
        plots
          .slice(0, multi ? 2 : 1)
          .map((source, i) => (
            <AudioOverview
              key={i}
              source={multi?.files?.[i].peakIndex ?? source}
              sourceOffset={multi?.voices[i].offset}
              extent={all}
              viewport={preview ?? view}
              playhead={time}
              onPreview={setPreview}
              onViewportChange={change}
              onSeek={seek}
              onResetView={reset}
            />
          ))}
      {tracks.map(({ label, regions }, i) => {
        const voice = multi?.voices[i];
        const offset = voice?.offset ?? 0;
        const id = multi?.tracks[i].id;
        const marks = [...(props.regions ?? []), ...(regions ?? [])].filter(
          (r) => r.end > view.start && r.start < view.end,
        );
        const gaps = (multi?.gaps[i] ?? [])
          .filter((r) => r.end > view.start && r.start < view.end)
          .map((r) => ({
            ...r,
            label: "缺包",
            color:
              "repeating-linear-gradient(120deg, transparent 0 4px, color-mix(in srgb, currentColor 14%, transparent) 4px 5px)",
          }));
        return (
          <div key={i} className="ma-pair-row" data-active={active === i || undefined}>
            {multi && id !== undefined ? (
              <button
                type="button"
                className="ma-track-select"
                data-ma-playback-space=""
                aria-pressed={active === i}
                onClick={() => multi.setActiveTrack(id)}
              >
                <b>{i ? "B" : "A"}</b>
                {label}
                {live && gaps.length > 0 && <small>缺失 {gaps.length} 段</small>}
              </button>
            ) : (
              <strong>{label}</strong>
            )}
            <ComparisonPlot
              file={multi?.files?.[i]}
              manual={props.viewport ?? nav.manual ?? (!playing ? view : undefined)}
              analysis={
                voice && analysisSettings ? { session: voice.session, settings: analysisSettings } : undefined
              }
              source={plots[i]}
              sourceOffset={offset}
              scale={props.scale}
              palette={props.palette}
              showLegend={props.showLegend}
              minDB={props.minDB}
              maxDB={props.maxDB}
              refreshHz={live ? 25 : 60}
              viewport={preview ?? view}
              extent={all}
              regions={[...marks, ...gaps]}
              minHz={band?.[0] ?? props.minHz}
              maxHz={Math.min(limit, band?.[1] ?? props.maxHz ?? limit)}
              amplitudeScale={gain}
              onAmplitudeScaleChange={setGain}
              onFrequencyRangeChange={(v) => {
                const next: [number, number] = [Math.min(limit - 1, v[0]), Math.min(limit, v[1])];
                if (props.onFrequencyRangeChange) props.onFrequencyRangeChange(next);
                else setBand(next);
              }}
              onViewportChange={change}
              onResetView={reset}
              selection={range}
              onSelect={select}
              playhead={time}
              onSeek={
                seek &&
                ((t) => {
                  nav.place(view);
                  const region = marks.find((r) => t >= r.start && t < r.end);
                  select(region);
                  seek(region?.start ?? t, view);
                })
              }
            />
          </div>
        );
      })}
      {range && <SelectionControls range={range} player={player} onClear={() => select()} />}
      {multi?.expired && <span role="status">回听位置已过期，已移至缓存起点</span>}
      {transport && player && (
        <PlaybackControls
          shortcuts={false}
          variant="embedded"
          player={{
            ...player,
            toggle,
            seek(t: number) {
              select();
              const width = view.end - view.start;
              const next = t >= view.start && t <= view.end ? view : fit(all, t - width / 2, width);
              nav.place(next);
              props.onViewportChange?.(next);
              seek?.(t, next);
            },
          }}
          actions={
            <>
              {live && multi && (
                <IconButton
                  label="返回现场"
                  data-ma-playback-space=""
                  variant="ghost"
                  selected={multi.isLive}
                  onClick={() => {
                    select();
                    nav.resume();
                    multi.returnToLive();
                  }}
                >
                  <Radio />
                </IconButton>
              )}
              <IconButton
                label="电平表"
                data-ma-playback-space=""
                variant="ghost"
                selected={levels}
                aria-pressed={levels}
                onClick={() => showLevels(!levels)}
              >
                <Gauge />
              </IconButton>
            </>
          }
        />
      )}
      {live && multi && (
        <div className="ma-live-state">
          {multi.isLive ? "现场监听" : "历史回听"} · 距现场{" "}
          {Math.max(0, multi.duration - multi.time).toFixed(2)} s
        </div>
      )}
      {levels &&
        (live && !playing ? (
          <LiveLevels source={plots[active]} />
        ) : (
          <PlaybackLevels source={plots[active]} time={playing ? time : undefined} />
        ))}
    </div>
  );
}

function ComparisonPlot({
  file,
  manual,
  analysis,
  ...scope
}: ScopeProps & { file?: FileStream; manual?: Interval; analysis?: SessionAnalysis }) {
  const offset = scope.sourceOffset ?? 0;
  const view = manual &&
    file && {
      start: Math.max(0, manual.start - offset),
      end: Math.min(file.timelineEnd, manual.end - offset),
    };
  const { detail, error } = useFileDetail(file, view && view.end > view.start ? view : undefined);
  const computed = useSessionAnalysis(
    analysis && { ...analysis, session: detail?.session ?? analysis.session },
    true,
  );
  return (
    <div className="ma-plots">
      {(error || computed?.error) && <span role="alert">{error || computed?.error}</span>}
      {computed?.busy && <span className="ma-reanalyzing">正在重算语谱图…</span>}
      <AudioScope {...scope} source={computed?.output?.history ?? detail?.session.history ?? scope.source} />
    </div>
  );
}
function Thumbnail({
  track,
  selected,
  focus,
  maxHz,
}: {
  track: AudioTrack;
  selected: boolean;
  focus: () => void;
  maxHz?: number;
}) {
  const levels = useAudioLevels(track.source);
  return (
    <div className="ma-thumbnail">
      <AudioScope
        axisPosition="hidden"
        wheelZoom={false}
        source={track.source}
        maxHz={maxHz}
        seconds={10}
        pixelRatio={1}
        refreshHz={10}
      />
      <button type="button" onClick={focus} aria-pressed={selected} aria-label={"聚焦 " + track.label}>
        {track.label}
        <span>{levels && levels.peakDB.toFixed(1) + " dBFS"}</span>
      </button>
    </div>
  );
}
export function AudioMonitor({
  tracks,
  focus,
  onFocusChange,
  ...props
}: {
  tracks: readonly AudioTrack[];
  focus: number;
  onFocusChange: (index: number) => void;
} & Omit<WorkbenchProps, "source">) {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const media = matchMedia("(max-width: 720px)");
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  if (!tracks[focus]) return null;
  return (
    <div className="ma-workbench">
      {compact ? (
        <Select
          label="聚焦声道"
          value={String(focus)}
          options={tracks.map(({ label }, i) => ({ value: String(i), label }))}
          onValueChange={(v) => onFocusChange(+v)}
        />
      ) : (
        <div className="ma-thumbnails">
          {tracks.map((track, i) => (
            <Thumbnail
              key={i}
              maxHz={props.maxHz}
              track={track}
              selected={i === focus}
              focus={() => onFocusChange(i)}
            />
          ))}
        </div>
      )}
      <AudioWorkbench
        key={focus}
        seconds={10}
        refreshHz={25}
        pixelRatio={1}
        {...props}
        source={tracks[focus].source}
      />
    </div>
  );
}

export { useAnalysisParameters, ParameterNumber } from "./parameters.js";

export { AudioAnalysisDialog, type AudioAnalysisDialogProps } from "./analysis-dialog.js";
