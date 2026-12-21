import { usePlaybackShortcut, type Shortcuts } from "./shortcuts.js";
export { PlaybackShortcuts, usePlaybackShortcut, type Shortcuts } from "./shortcuts.js";
import type { Interval } from "./scope.js";
import { lazy, Suspense, useState, useRef, useEffect, type CSSProperties, type ReactNode } from "react";
import {
  ChartNoAxesColumn,
  LoaderCircle,
  Pause,
  Play,
  RotateCw,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { IconButton, Popover, Slider, Tooltip } from "@eacsu/mina-ui";
import type { WindowPlayer } from "./window-player.js";
export * from "./window-player.js";
export * from "./live.js";
export function useAudioPlayer(
  src: string | Blob,
  durationHint = 0,
  preload: "none" | "metadata" = "none",
) {
  const ref = useRef<HTMLAudioElement>(null);
  const [volume, setVolume] = useState(1);
  const previousVolume = useRef(1);
  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume]);
  const [state, set] = useState<
    "idle" | "loading" | "playing" | "paused" | "error"
  >("idle");
  const [time, setTime] = useState(0),
    [measuredDuration, setDuration] = useState(0);
  const duration =
    measuredDuration ||
    (Number.isFinite(durationHint) && durationHint > 0 ? durationHint : 0);
  const ticket = useRef(0);
  const loopStart = useRef<number | null>(null);
  const rangeStart = useRef(0);
  const stopAt = useRef<number | null>(null);
  const pending = useRef<number | null>(null);
  function sync(el: HTMLAudioElement) {
    if (pending.current !== null) {
      if (!el.currentTime || el.currentTime < pending.current) return;
      pending.current = null;
    }
    if (stopAt.current !== null && el.currentTime >= stopAt.current) {
      if (loopStart.current !== null) {
        el.currentTime = loopStart.current;
        setTime(el.currentTime);
        return;
      }
      el.pause();
      el.currentTime = stopAt.current;
      stopAt.current = null;
    }
    setTime(el.currentTime);
  }
  useEffect(() => {
    if (state !== "playing") return;
    let frame = 0;
    function advance() {
      const el = ref.current;
      if (!el || el.paused) return;
      sync(el);
      frame = requestAnimationFrame(advance);
    }
    advance();
    return () => cancelAnimationFrame(frame);
  }, [state, src]);
  useEffect(() => {
    const element = ref.current!;
    stopAt.current = pending.current = loopStart.current = null;
    if (preload === "metadata")
      element.src = typeof src === "string" ? src : URL.createObjectURL(src);
    set("idle");
    setTime(0);
    setDuration(0);
    return () => {
      ticket.current++;
      element.pause();
      if (src instanceof Blob && element.src) URL.revokeObjectURL(element.src);
      element.removeAttribute("src");
      element.load();
    };
  }, [src, preload]);

  function play() {
    const el = ref.current!;
    const current = ++ticket.current;
    if (!el.hasAttribute("src"))
      el.src = typeof src === "string" ? src : URL.createObjectURL(src);
    if (el.error) el.load();
    if (pending.current !== null) el.currentTime = pending.current;
    if (el.paused) set("loading");
    void el.play().catch(() => {
      if (current === ticket.current) set("error");
    });
  }
  function pause() {
    ticket.current++;
    stopAt.current = loopStart.current = null;
    ref.current?.pause();
    set("paused");
  }
  function toggle() {
    stopAt.current = null;
    if (state === "playing" || state === "loading") pause();
    else play();
  }
  function playFrom(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    seek(seconds);
    play();
  }
  function seek(value: number) {
    if (!Number.isFinite(value)) return;
    const el = ref.current;
    const t = Math.max(0, Math.min(value, duration || Infinity));
    stopAt.current = null;
    if (el && el.readyState >= 1) {
      pending.current = null;
      el.currentTime = Math.min(t, el.duration);
      setTime(el.currentTime);
    } else {
      pending.current = t;
      setTime(t);
    }
  }
  function playRange(
    { start, end }: { start: number; end: number },
    loop = false,
    from = start,
  ) {
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      !(end > start && start >= 0)
    )
      throw new RangeError("无效的试听区间");
    seek(from >= start && from < end ? from : start);
    rangeStart.current = start;
    loopStart.current = loop ? start : null;
    stopAt.current = end;
    play();
  }
  const media = (
    <audio
      preload={preload}
      ref={ref}
      onTimeUpdate={(e) => sync(e.currentTarget)}
      onLoadedMetadata={(e) => {
        const el = e.currentTarget;
        setDuration(Number.isFinite(el.duration) ? el.duration : 0);
        if (pending.current !== null) {
          el.currentTime = Math.min(pending.current, el.duration);
          pending.current = null;
          sync(el);
        }
      }}
      onDurationChange={({ currentTarget: el }) => {
        if (Number.isFinite(el.duration)) setDuration(el.duration);
      }}
      onPlaying={() => set("playing")}
      onWaiting={(e) => {
        if (!e.currentTarget.paused) set("loading");
      }}
      onPause={(e) => {
        if (!e.currentTarget.error) set("paused");
      }}
      onEnded={() => {
        if (stopAt.current !== null && loopStart.current !== null) {
          ref.current!.currentTime = loopStart.current;
          play();
          return;
        }
        stopAt.current = null;
        set("paused");
      }}
      onError={(e) => {
        if (e.currentTarget.hasAttribute("src")) set("error");
      }}
    />
  );
  return {
    media,
    state,
    time,
    duration,
    toggle,
    seek,
    playFrom,
    pause,
    playRange,
    ref,
    volume,
    setVolume,
    previousVolume,
    setLoop: (loop: boolean) => {
      loopStart.current = loop ? rangeStart.current : null;
    },
  };
}
export type Player = ReturnType<typeof useAudioPlayer>;
export function VolumeControl({
  value,
  onChange,
  memory,
}: {
  value: number;
  onChange: (volume: number) => void;
  memory?: { current: number };
}) {
  const local = useRef(1);
  const previous = memory ?? local;
  const muted = value === 0;
  const Icon = muted ? VolumeX : value < 0.5 ? Volume1 : Volume2;
  function adjust(next: number) {
    if (next === 0 && value > 0) previous.current = value;
    onChange(next);
  }
  const [open, show] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const percent = Math.round(value * 100) + "%";
  function cancelClick() {
    clearTimeout(timer.current);
    timer.current = undefined;
  }
  useEffect(() => cancelClick, []);
  function toggleMute() {
    cancelClick();
    adjust(muted ? previous.current : 0);
  }
  return (
    <Tooltip
      content={percent}
      delayDuration={1000}
      side="left"
      trigger={
        <div
          className="ma-volume"
          onFocus={(e) => e.preventDefault()}
          onPointerMove={(e) => {
            if (!e.currentTarget.contains(e.target as Node)) e.preventDefault();
          }}
        >
          <Popover
            label="调节音量"
            side="top"
            align="center"
            surface="glass"
            open={open}
            onOpenChange={show}
            trigger={
              <IconButton
                label="音量"
                title={undefined}
                aria-description={muted ? "已静音" : percent}
                onClick={(e) => {
                  if (e.detail === 0) return;
                  e.preventDefault();
                  cancelClick();
                  if (e.detail === 1) timer.current = window.setTimeout(() => show(!open), 260);
                }}
                onBlur={cancelClick}
                onDoubleClick={toggleMute}
                onContextMenu={(e) => {
                  e.preventDefault();
                  toggleMute();
                }}
              >
                <Icon aria-hidden="true" />
              </IconButton>
            }
          >
            <Tooltip
              content={percent}
              delayDuration={1000}
              side="left"
              trigger={
                <div
                  className="ma-volume-rail"
                  onFocus={(e) => e.preventDefault()}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      show(false);
                    }
                  }}
                >
                  <Slider
                    aria-label="音量"
                    aria-orientation="vertical"
                    aria-valuetext={percent}
                    dir="ltr"
                    min={0}
                    max={1}
                    step={0.01}
                    value={value}
                    onChange={(e) => adjust(e.currentTarget.valueAsNumber)}
                  />
                </div>
              }
            />
          </Popover>
        </div>
      }
    />
  );
}
export type PlayerVariant = "default" | "compact" | "embedded";
export function PlaybackControls({
  player,
  compact: legacyCompact,
  variant,
  shortcuts,
  selection,
  actions,
}: {
  player: Player | WindowPlayer;
  compact?: boolean;
  variant?: PlayerVariant;
  shortcuts?: Shortcuts;
  selection?: Interval;
  actions?: ReactNode;
}) {
  const root = usePlaybackShortcut(player, shortcuts, selection);
  const compact = variant ? variant === "compact" : legacyCompact;
  const { time, duration, toggle, state, seek } = player;
  const buffer = "buffered" in player && duration > 0 ? player.buffered : undefined;
  const track = buffer
    ? ({
        "--ma-buffer-start": (buffer.start / duration) * 100 + "%",
        "--ma-buffer-end": (buffer.end / duration) * 100 + "%",
      } as CSSProperties)
    : undefined;
  const label = { playing: "暂停", loading: "取消加载", paused: "继续播放", idle: "播放", error: "重试" }[
    state
  ];
  const Icon = { idle: Play, paused: Play, playing: Pause, loading: LoaderCircle, error: RotateCw }[state];
  const [local, adjust] = useState(1);
  const windowVolume = "ref" in player ? undefined : player.setVolume;
  useEffect(() => {
    if (!compact) windowVolume?.(local);
  }, [windowVolume, local, compact]);
  function stamp(s: number) {
    return Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
  }
  return (
    <div ref={root} className="ma-player" data-variant={variant} data-compact={compact || undefined}>
      <IconButton label={label} variant="ghost" className="ma-play" onClick={toggle}>
        <Icon
          aria-hidden="true"
          fill={Icon === Play || Icon === Pause ? "currentColor" : "none"}
          className={state === "loading" ? "ma-loading" : undefined}
        />
      </IconButton>
      <span>{stamp(time)}</span>
      <Slider
        aria-label="播放位置"
        className="ma-position"
        data-buffered={buffer ? "" : undefined}
        style={track}
        min={"start" in player ? player.start : 0}
        max={duration}
        value={time}
        disabled={!duration}
        onChange={(e) => seek(e.currentTarget.valueAsNumber)}
        step={0.01}
      />
      <span className="ma-duration">{duration ? stamp(duration) : "–:––"}</span>
      {!compact &&
        ("ref" in player ? (
          <VolumeControl value={player.volume} onChange={player.setVolume} memory={player.previousVolume} />
        ) : (
          <VolumeControl value={local} onChange={adjust} />
        ))}
      {actions}
      {state === "error" && (
        <span role="alert">{("error" in player && player.error) || "无法播放这段音频"}</span>
      )}
    </div>
  );
}
const AnalysisDialog = lazy(async () => ({
  default: (await import("./analysis-dialog.js")).AudioAnalysisDialog,
}));
export interface AudioPlayerProps {
  src: string | Blob;
  durationHint?: number;
  analysis?: boolean;
  variant?: PlayerVariant;
  shortcuts?: Shortcuts;
  children?: (player: Player) => ReactNode;
}
function Transport({
  src,
  player,
  analysis,
  variant,
  shortcuts,
  compact,
}: {
  src: string | Blob;
  player: Player;
  analysis: boolean;
  compact?: boolean;
  variant?: PlayerVariant;
  shortcuts?: Shortcuts;
}) {
  const [open, show] = useState(false);
  useEffect(() => show(false), [src, analysis]);
  return (
    <>
      <PlaybackControls
        player={player}
        compact={compact}
        variant={variant}
        shortcuts={shortcuts}
        actions={
          analysis && (
            <IconButton
              className="ma-analyze"
              label="音频分析"
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => show(true)}
            >
              <ChartNoAxesColumn aria-hidden="true" />
            </IconButton>
          )
        }
      />
      {analysis && open && (
        <Suspense fallback={<span role="status">正在打开分析工作台…</span>}>
          <AnalysisDialog shortcuts={shortcuts} player={player} src={src} open={open} onOpenChange={show} />
        </Suspense>
      )}
    </>
  );
}
export function AudioPlayer({
  src,
  durationHint,
  children,
  variant,
  shortcuts,
  analysis = true,
}: AudioPlayerProps) {
  const player = useAudioPlayer(src, durationHint);
  return (
    <>
      {player.media}
      {children ? (
        children(player)
      ) : (
        <Transport shortcuts={shortcuts} variant={variant} src={src} player={player} analysis={analysis} />
      )}
    </>
  );
}
export function AudioPreview({
  src,
  durationHint,
  shortcuts,
  analysis = false,
}: Omit<AudioPlayerProps, "children">) {
  return (
    <AudioPlayer src={src} durationHint={durationHint}>
      {(player) => <Transport shortcuts={shortcuts} src={src} player={player} analysis={analysis} compact />}
    </AudioPlayer>
  );
}
export * from "./comparison-player.js";
