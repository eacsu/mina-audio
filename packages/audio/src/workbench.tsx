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
export function AudioComparison({
  tracks,
  player,
  shortcuts,
  followMode,
  followAnchor,
  ...display
}: {
  tracks: readonly [AudioTrack, AudioTrack];
  player?: Player | WindowPlayer;
  shortcuts?: Shortcuts;
} & FollowOptions &
  Pick<ScopeProps, "regions" | "scale" | "minHz" | "maxHz" | "minDB" | "maxDB" | "palette">) {
  const [band, setBand] = useState<[number, number]>();
  const [range, select] = useState<Interval>();
  const root = usePlaybackShortcut(player, shortcuts, range);
  const [a, b] = tracks;
  useEffect(() => {
    setBand(undefined);
    select(undefined);
  }, [a.source, b.source]);
  const all = { start: Math.min(a.source.start, b.source.start), end: Math.max(a.source.end, b.source.end) };
  const [preview, setPreview] = useState<Interval>();
  const nav = useTimeWindow(
    all,
    player?.time,
    10,
    a.source,
    { followMode, followAnchor },
    player?.state === "playing" || player?.state === "loading",
  );
  const limit = Math.min(a.source.format.sampleRate, b.source.format.sampleRate) / 2;
  return (
    <div ref={root} className="ma-workbench ma-compare">
      <AudioOverview
        source={a.source}
        extent={all}
        viewport={nav.view}
        playhead={player?.time}
        onPreview={setPreview}
        onViewportChange={(next, action) => {
          if (!action) return nav.change(next);
          select(undefined);
          nav.place(next);
        }}
        onSeek={player?.seek}
        onResetView={() => nav.follow(player?.time)}
      />
      {tracks.map(({ source, label }, i) => (
        <div key={i}>
          <strong>{label}</strong>
          <AudioScope
            {...display}
            source={source}
            refreshHz={60}
            viewport={preview ?? nav.view}
            extent={all}
            minHz={band?.[0] ?? display.minHz}
            maxHz={band?.[1] ?? display.maxHz ?? limit}
            onFrequencyRangeChange={(v) => setBand([Math.min(limit - 1, v[0]), Math.min(limit, v[1])])}
            onViewportChange={nav.change}
            onResetView={() => {
              nav.follow(player?.time);
              setBand(undefined);
            }}
            selection={range}
            onSelect={select}
            playhead={player?.time}
            onSeek={
              player &&
              ((t) => {
                nav.place(nav.view);
                player.seek(t);
              })
            }
          />
        </div>
      ))}
      {range && <SelectionControls range={range} player={player} onClear={() => select(undefined)} />}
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
